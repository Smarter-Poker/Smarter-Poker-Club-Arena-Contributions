import { doorRosterCapsule } from '../horseAcceptedRoster/fixture.test-support.js';
import { retainHorseTurnClock } from '../../engine/HorseTurnClockReceipt.js';
/** The accepted-hand transaction is the sole hand-history persistence owner. */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ServerTableEngineBase } from '../../engine/ServerTableEngineBase.js';
import type { CompletedHandObservation } from '../../engine/horseDecision/protocol.js';

// ── A minimal chainable PostgREST double ────────────────────────────────────
interface Call {
  table: string;
}

const calls: Call[] = [];
const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
const retentionCalls: Record<string, unknown>[] = [];
/** Ordered replies for the accepted-hand transaction. */
let atomicRpcResults: Array<{ data: unknown; error: unknown }> = [];
/** The reply fn_ca_resume_hand_submission gives a restarted engine. */
let terminalRead: { data: any; error: unknown } | undefined;
/** The stored hand_history row a resume reads back for the memory-domain count. */
let storedHandRead: { data: unknown; error: unknown } | Error | undefined;
let resumeReply: { data: unknown; error: unknown } = { data: null, error: null };
/** Ordered replies for fn_ca_retain_hand_submission; empty means a fresh retention. */
let retentionReplies: Array<{ data: unknown; error: unknown } | Error> = [];
/** PER-HAND OPTION RECEIPTS: every ca_horse_hand_receipts write, and what the table answers ('hang' never answers). */
const receiptWrites: { rows: Record<string, unknown>[]; options: unknown }[] = [];
let receiptWriteReply: { error: unknown } | Error | 'hang' = { error: null };

vi.mock('./client.js', () => ({
  supabase: {
    from: (table: string) => {
      calls.push({ table });
      if (table === 'hand_atomic_commits' && terminalRead) {
        const read = { select: () => read, eq: () => read, maybeSingle: async () => terminalRead };
        return read;
      }
      if (table === 'hand_history' && storedHandRead) {
        const stored = storedHandRead;
        const read = {
          select: () => read,
          eq: () => read,
          maybeSingle: async () => {
            if (stored instanceof Error) throw stored;
            return stored;
          },
        };
        return read;
      }
      if (table === 'ca_horse_hand_receipts') {
        const reply = receiptWriteReply;
        return {
          upsert: (rows: Record<string, unknown>[], options: unknown) => {
            receiptWrites.push({ rows, options });
            return {
              abortSignal: () => {
                if (reply === 'hang') return new Promise(() => {});
                if (reply instanceof Error) return Promise.reject(reply);
                return Promise.resolve(reply);
              },
            };
          },
        };
      }
      throw new Error(`unexpected legacy table write: ${table}`);
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'ca_project_hand_stats_facts' && args.p_hand_id === null)
        return { data: { horse_daily_rollups_contract: 1 }, error: null };
      if (fn === 'fn_ca_retain_hand_submission') {
        retentionCalls.push(args.p_request as Record<string, unknown>);
        const scripted = retentionReplies.shift();
        if (scripted instanceof Error) throw scripted;
        if (scripted) return scripted;
        return {
          data: {
            retained: true,
            submission_id: (args.p_request as any).p_hand_row.id,
            request_hash: 'b'.repeat(64),
          },
          error: null,
        };
      }
      if (fn === 'fn_ca_resume_hand_submission') return resumeReply;
      rpcCalls.push({ fn, args });
      if (fn === 'fn_ca_commit_hand_settlement' || fn === 'fn_ca_commit_hand_submission') {
        const result = atomicRpcResults.shift() ?? {
          data: { success: false, reason: 'missing_test_reply' },
          error: null,
        };
        return fn === 'fn_ca_commit_hand_submission' && result.data
          ? {
              ...result,
              data: {
                submission_id: args.p_submission_id,
                submission_hash: 'b'.repeat(64),
                snapshot_completed: true,
                ...(result.data as object),
              },
            }
          : result;
      }
      return { data: null, error: null };
    },
  },
}));

const mockWakeHandProjection = vi.fn(async () => ({
  projected: 0,
  alreadyCompleted: 0,
  deferred: 0,
  failed: 0,
}));
const mockClaimLocalPostCommitEnvelope = vi.fn();
vi.mock('./handProjection.js', () => ({
  wakeHandProjection: () => mockWakeHandProjection(),
  claimLocalPostCommitEnvelope: (id: string) => mockClaimLocalPostCommitEnvelope(id),
}));

const mockReportError = vi.fn();
const mockReportThrottled = vi.fn();
vi.mock('../errorReporter.js', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
  // Reached only by a failed completed-hand profile read (the durable-read cases below).
  isOpponentMemoryBusyRefusal: (error: unknown) =>
    error instanceof Error && error.message === 'opponent memory unavailable: busy',
  reportThrottled: (...args: unknown[]) => mockReportThrottled(...args),
}));
// The completed-hand profile read, real by default; one case forces a schema and a failed read.
const memoryMocks = vi.hoisted(() => ({
  schema: vi.fn(),
  readExact: vi.fn(),
  readLegacy: vi.fn(),
  completedGate: null as unknown,
}));
vi.mock('../HorseOpponentMemory.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../HorseOpponentMemory.js')>();
  memoryMocks.schema.mockImplementation(() => original.horseOpponentMemorySchema());
  memoryMocks.readLegacy.mockImplementation(original.readHorseOpponentProfiles);
  memoryMocks.completedGate = original.admitCompletedHandExactRead;
  return {
    ...original,
    horseOpponentMemorySchema: () => memoryMocks.schema(),
    readHorseOpponentProfiles: (...args: Parameters<typeof original.readHorseOpponentProfiles>) =>
      memoryMocks.readLegacy(...args),
  };
});
vi.mock('../HorseExactOpponentMemory.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../HorseExactOpponentMemory.js')>();
  memoryMocks.readExact.mockImplementation(original.readExactHorseOpponentProfiles);
  return {
    ...original,
    readExactHorseOpponentProfiles: (
      ...args: Parameters<typeof original.readExactHorseOpponentProfiles>
    ) => memoryMocks.readExact(...args),
  };
});

interface CompletedHandObservationPayload {
  horseTurnClocks?: CompletedHandObservation['horseTurnClocks'];
  generation: number;
  fence: string;
  handKey: string;
  committedHandId?: string;
  acceptedActorRoster?: CompletedHandObservation['acceptedActorRoster'];
  actions: CompletedHandObservation['actions'];
  bigBlind: number;
  showdown: unknown;
  scope: string | null | undefined;
}

const mockObserveCompletedHand = vi.fn(async (observation: CompletedHandObservationPayload) => ({
  type: 'ACK' as const,
  requestId: 1,
  generation: observation.generation,
  fence: observation.fence,
  operation: 'OBSERVE_COMPLETED_HAND' as const,
}));
const mockGetLiveHorseDecisionWorker = vi.fn(() => ({
  observeCompletedHand: mockObserveCompletedHand,
}));
vi.mock('../../engine/horseDecision/index.js', () => ({
  getLiveHorseDecisionWorker: () => mockGetLiveHorseDecisionWorker(),
}));

import {
  logHandHistory as rawLogHandHistory,
  flushPendingHandHistoryObservationsForTests,
  buildHandHistoryTiers,
  isLedgerInvariantRefusal,
  resumeRetainedHandSubmission,
  RetainedHandSubmissionRefusedError,
  LEDGER_INVARIANT_REFUSED,
  HAND_COMMIT_RETRY_DELAYS_MS,
} from './handHistory.js';
const logHandHistory: typeof rawLogHandHistory = async (input) => {
  const result = await rawLogHandHistory(input);
  await flushPendingHandHistoryObservationsForTests();
  return result;
};
import { persistedKnockoutEvidence } from '../../tournament/bountyAttributionGate.js';
import type { HorsePublicActionNode } from '../../engine/HorsePublicActionNode.js';
import { captureHandSeatGenerations } from '../../engine/handSeatGeneration.js';
import { horseCompletedHandKey } from '../../engine/HorseDecisionHandBinding.js';
import { drainHorseNets, drainHorsePlay } from '../HorseHandReview.js';
import {
  handMemoryDomainLoggedTotal,
  handMemoryDomainMissingTotal,
} from '../../observability/engineInstruments.js';

const GLOBAL_HAND = 1_400_001;
const historyId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const leaseGeneration = 'bbbbbbbb-0000-4000-8000-000000000001';

function params(handNumber = GLOBAL_HAND) {
  return {
    tableId: '11111111-1111-1111-1111-111111111111',
    handNumber,
    gameVariant: 'nlh',
    smallBlind: 1,
    bigBlind: 2,
    potSize: 40,
    rakeAmount: 2,
    communityCards: ['As', 'Kd', '7c'],
    winners: [{ userId: 'u1', amount: 38 }],
    players: [
      { userId: 'u1', username: 'A', seat: 1, stack: 100, cards: [] },
      { userId: 'u2', username: 'B', seat: 2, stack: 100, cards: [] },
    ],
    actions: [
      { seat: 1, userId: 'u1', action: 'bet', amount: 20, stage: 'flop' },
      { seat: 2, userId: 'u2', action: 'fold', stage: 'flop' },
    ],
  };
}

const atomicParams = (handNumber = GLOBAL_HAND + 500) => ({
  ...params(handNumber),
  atomicCommit: {
    stacks: [
      { user_id: 'u1', stack: 118, stack_before: 100 },
      { user_id: 'u2', stack: 80, stack_before: 100 },
    ],
    rake: 2,
    bbj: 0,
    ref: `hand:${handNumber}`,
    inflow: 0,
    leaseInstanceId: 'engine-instance-1',
    leaseGeneration,
  },
});

function identityParams() {
  const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const publicNode: HorsePublicActionNode = Object.freeze({
    version: 1,
    status: 'captured',
    variant: 'nlh',
    mode: 'cash',
    asset: 'chips',
    chipUnit: 0.01,
    street: 'flop',
    dealerSeat: 2,
    actorSeat: 1,
    smallBlind: 1,
    bigBlind: 2,
    ante: 0,
    anteType: 'per_player',
    allInOrFold: false,
    bombPot: false,
    boardCount: 1,
    boards: Object.freeze(['AsKd7c']),
    pot: 20,
    currentBet: 0,
    toCall: 0,
    structure: 'no_limit',
    minRaiseTo: 2,
    maxRaiseTo: 100,
    fixedBetSize: null,
    wagersCapped: false,
    legalActions: Object.freeze(['fold', 'check', 'bet', 'all_in'] as const),
    seats: Object.freeze([
      Object.freeze([1, 100, 0, 10, 0, 0, 0] as const),
      Object.freeze([2, 100, 0, 10, 0, 0, 0] as const),
    ]),
  });
  return {
    ...atomicParams(),
    handId: historyId,
    seatGenerations: captureHandSeatGenerations([
      {
        user_id: userId,
        seat_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        seat_joined_at: '2026-09-12T10:00:00.123456+00:00',
      },
    ]),
    actions: [
      { seat: 1, userId, stage: 'flop', action: 'rit_board_2:AsKd7c' },
      { seat: 1, userId, stage: 'flop', action: 'check', publicNode, origin: 'forced' as const },
      {
        seat: 1,
        userId,
        stage: 'flop',
        action: 'bet',
        amount: 20,
        publicNode,
        origin: 'player' as const,
      },
    ],
  };
}

const obligationsParams = (handNumber = GLOBAL_HAND + 600) => {
  const input = atomicParams(handNumber);
  const assertLeaseAuthority = vi.fn();
  return {
    ...input,
    handId: historyId,
    atomicCommit: {
      ...input.atomicCommit,
      assertLeaseAuthority,
      acceptedPostCommitFacts: {
        contributions: { u1: 20, u2: 20 },
        returned_uncalled: {},
        insurance: [],
      },
      postCommitObligations: {
        version: 1 as const,
        time_banks: [
          { user_id: 'u1', uses_remaining: 1, seconds_remaining: 25 },
          { user_id: 'u2', uses_remaining: 0, seconds_remaining: 0 },
        ],
        rake: {
          club_id: 'cccccccc-0000-4000-8000-000000000001',
          amount: 2,
          bbj: 0,
          pot: 40,
          num_players: 2,
          contributions: { u1: 20, u2: 20 },
          returned_uncalled: {},
          tournament_id: null,
          method: 'WEIGHTED_CONTRIBUTED',
        },
        bbj_contribution: null,
        promo_playthrough: [
          {
            club_id: 'cccccccc-0000-4000-8000-000000000001',
            user_id: 'u1',
            wagered: 20,
          },
          {
            club_id: 'cccccccc-0000-4000-8000-000000000001',
            user_id: 'u2',
            wagered: 20,
          },
        ],
        insurance: [],
        pending_addons: { enabled: true as const, max_buy_in: 200 },
      },
    },
    assertLeaseAuthority,
  };
};

const acceptAtomicHand = () => {
  atomicRpcResults = [
    {
      data: { success: true, atomic_hand_commit: true, history_id: historyId },
      error: null,
    },
  ];
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mockClaimLocalPostCommitEnvelope.mockReset();
  terminalRead = undefined;
  storedHandRead = undefined;
  calls.length = 0;
  rpcCalls.length = 0;
  retentionCalls.length = 0;
  retentionReplies = [];
  atomicRpcResults = [];
  resumeReply = { data: null, error: null };
  mockReportError.mockReset();
  mockReportThrottled.mockReset();
  receiptWrites.length = 0;
  receiptWriteReply = { error: null };
  mockWakeHandProjection.mockClear();
  mockGetLiveHorseDecisionWorker.mockClear();
  mockObserveCompletedHand.mockReset();
  mockObserveCompletedHand.mockImplementation(async (observation) => ({
    type: 'ACK' as const,
    requestId: 1,
    generation: observation.generation,
    fence: observation.fence,
    operation: 'OBSERVE_COMPLETED_HAND' as const,
  }));
});

describe('confirmed original hand lane rollback', () => {
  const rollback = (input: ReturnType<typeof obligationsParams>, changes = {}) => ({
    data: {
      success: false,
      atomic_hand_commit: false,
      reason: 'atomic_hand_rolled_back',
      sqlstate: '55P03',
      error: 'F06_RETRY_CANONICAL_LANE',
      table_id: input.tableId,
      hand_number: input.handNumber,
      commit_hash: 'a'.repeat(64),
      ...changes,
    },
    error: null,
  });

  it('exhausts exactly two bounded waits without rebuilding or projecting the original', async () => {
    vi.useFakeTimers();
    try {
      const input = obligationsParams();
      atomicRpcResults = [rollback(input), rollback(input), rollback(input)];
      const pending = logHandHistory(input).catch((error: Error) => error);
      await vi.advanceTimersByTimeAsync(249);
      expect(rpcCalls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(rpcCalls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(999);
      expect(rpcCalls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(String(await pending)).toContain(
        'atomic hand commit refused (atomic_hand_rolled_back)'
      );
      expect(rpcCalls).toHaveLength(3);
      expect(rpcCalls.every((call) => call.args === rpcCalls[0].args)).toBe(true);
      expect(retentionCalls).toHaveLength(1);
      expect(input.assertLeaseAuthority).toHaveBeenCalledTimes(4);
      expect(mockWakeHandProjection).not.toHaveBeenCalled();
      expect(mockObserveCompletedHand).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { atomic_hand_commit: true },
    { reason: 'payload_mismatch' },
    { table_id: '22222222-2222-2222-2222-222222222222' },
    { hand_number: 123 },
    { commit_hash: 'unproved' },
    { sqlstate: '23514' },
  ])('refuses a noncanonical or permanent rollback immediately: %j', async (changes) => {
    const input = obligationsParams();
    atomicRpcResults = [rollback(input, changes)];
    await expect(logHandHistory(input)).rejects.toThrow('atomic hand commit refused');
    expect(rpcCalls).toHaveLength(1);
    expect(retentionCalls).toHaveLength(1);
    expect(mockWakeHandProjection).not.toHaveBeenCalled();
  });

  it('reasserts the original lease before retrying a confirmed lane rollback', async () => {
    vi.useFakeTimers();
    try {
      const input = obligationsParams();
      atomicRpcResults = [rollback(input)];
      const pending = logHandHistory(input).catch((error: Error) => error);
      await vi.advanceTimersByTimeAsync(0);
      input.assertLeaseAuthority.mockImplementation(() => {
        throw new Error('atomic hand commit refused (lease_proof_expired)');
      });
      await vi.advanceTimersByTimeAsync(250);
      expect(String(await pending)).toContain('lease_proof_expired');
      expect(rpcCalls).toHaveLength(1);
      expect(retentionCalls).toHaveLength(1);
      expect(mockWakeHandProjection).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('logHandHistory - worker-owned completed-hand observation', () => {
  it.each([
    undefined,
    null,
    { version: 1 as const, speed: 'table' as const, ante: 'big_blind' as const },
  ])(
    'retains original public rules or explicit unknown without blocking acceptance: %j',
    async (publicMemoryDomain) => {
      acceptAtomicHand();
      await logHandHistory({ ...identityParams(), publicMemoryDomain });
      const row = rpcCalls[0].args.p_hand_row as Record<string, unknown>;
      if (publicMemoryDomain) expect(row.public_memory_domain).toEqual(publicMemoryDomain);
      else expect(row).not.toHaveProperty('public_memory_domain');
      expect(mockObserveCompletedHand).toHaveBeenCalled();
      expect(
        (mockObserveCompletedHand.mock.calls[0][0] as CompletedHandObservation).publicMemoryDomain
      ).toEqual(publicMemoryDomain);
      // STYLE READ M1: the hand's own format goes with every hand that carries a valid public domain
      const sent = mockObserveCompletedHand.mock.calls[0][0] as CompletedHandObservation;
      if (publicMemoryDomain) expect(sent.styleMemoryMode).toBe('cash');
      else expect(sent).not.toHaveProperty('styleMemoryMode');
    }
  );

  // A FAILED REFRESH IS NOT A NEWER PROFILE (2026-11-15): the worker must be able to tell a failed
  // completed-hand profile read from a read that found no saved row (MEMORY-READ-ROOT-CAUSE.md).
  it.each([
    [
      'timed out',
      Object.assign(new Error('exact public memory unavailable: 57014'), { code: '57014' }),
    ],
    ['refused busy', new Error('opponent memory unavailable: busy')],
    // L1: the exact reader THROWS on a receipt that fails validation (HorseExactOpponentMemory.ts), so an
    // invalid response is a failed read, never "no saved row".
    ['an invalid receipt', new Error('exact public memory unavailable')],
  ])('names a %s completed-hand profile read as failed', async (_kind, failure) => {
    acceptAtomicHand();
    memoryMocks.schema.mockResolvedValueOnce('installed');
    memoryMocks.readExact.mockRejectedValueOnce(failure);
    await logHandHistory({
      ...identityParams(),
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    });
    expect(memoryMocks.readExact).toHaveBeenCalled();
    const sent = mockObserveCompletedHand.mock.calls[0][0] as CompletedHandObservation;
    expect(sent.durableOpponentProfiles).toEqual([]);
    expect(sent.durableOpponentProfilesRead).toBe('failed');
  });
  // M1: the legacy completed-hand read (no public memory domain) is admitted on the completed-hand gate.
  it('admits the legacy completed-hand read on the completed-hand gate and names its failure', async () => {
    acceptAtomicHand();
    memoryMocks.schema.mockResolvedValueOnce('installed');
    memoryMocks.readLegacy.mockRejectedValueOnce(
      Object.assign(new Error('opponent memory unavailable: 57014'), { code: '57014' })
    );
    await logHandHistory(identityParams());
    expect(memoryMocks.readLegacy).toHaveBeenCalled();
    const args = memoryMocks.readLegacy.mock.calls.at(-1)!;
    expect(args[5]).toBe(memoryMocks.completedGate);
    const sent = mockObserveCompletedHand.mock.calls[0][0] as CompletedHandObservation;
    expect(sent.durableOpponentProfilesRead).toBe('failed');
  });
  it('sends no failure mark when the completed-hand profile read succeeds empty', async () => {
    acceptAtomicHand();
    memoryMocks.schema.mockResolvedValueOnce('installed');
    memoryMocks.readExact.mockResolvedValueOnce([]);
    await logHandHistory({
      ...identityParams(),
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    });
    expect(memoryMocks.readExact).toHaveBeenCalled();
    const sent = mockObserveCompletedHand.mock.calls[0][0] as CompletedHandObservation;
    expect(sent.durableOpponentProfiles).toEqual([]);
    expect(sent).not.toHaveProperty('durableOpponentProfilesRead');
  });

  it('returns handId immediately after atomic commit without blocking settlement on a slow opponent-memory read (1e532243)', async () => {
    acceptAtomicHand();
    memoryMocks.schema.mockResolvedValueOnce('installed');
    let releaseRead: (rows: []) => void = () => {};
    memoryMocks.readExact.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseRead = resolve;
        })
    );
    try {
      const settled = await Promise.race([
        rawLogHandHistory({
          ...identityParams(),
          publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
        }),
        new Promise<'BLOCKED'>((resolve) => setTimeout(() => resolve('BLOCKED'), 50)),
      ]);
      expect(settled).toMatchObject({ handId: historyId, settlementCommitted: true });
      expect(mockObserveCompletedHand).not.toHaveBeenCalled();
    } finally {
      releaseRead([]);
      await flushPendingHandHistoryObservationsForTests();
    }
    expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
  });

  it('STYLE READ: a malformed public domain sends no style format', async () => {
    acceptAtomicHand();
    await logHandHistory({ ...identityParams(), publicMemoryDomain: { version: 9 } as never });
    expect(mockObserveCompletedHand.mock.calls[0][0]).not.toHaveProperty('styleMemoryMode');
  });

  it('keeps the Horse clock in protected accepted facts and out of the public history fields', async () => {
    vi.stubEnv('GIT_COMMIT_SHA', 'a'.repeat(40));
    try {
      const input = obligationsParams();
      const index = 1;
      const action = { ...input.actions[index]!, timestamp: 1000, origin: 'horse_policy' as const };
      retainHorseTurnClock(action, 100, 2000, 'strategy');
      atomicRpcResults = [
        {
          data: {
            success: true,
            atomic_hand_commit: true,
            history_id: historyId,
            post_commit_completed: true,
            post_commit_obligations: true,
            post_commit_payload_hash: 'c'.repeat(64),
          },
          error: null,
        },
      ];
      await logHandHistory({
        ...input,
        actions: input.actions.map((row, i) => (i === index ? action : row)),
      });
      const clocks = [
        {
          actionIndex: index,
          startedAtMs: 100,
          deadlineMs: 2000,
          acceptedAtMs: action.timestamp,
          path: 'strategy',
        },
      ];
      expect(mockObserveCompletedHand.mock.calls[0][0]).toMatchObject({ horseTurnClocks: clocks });
      const retained = retentionCalls[0] as any;
      const { _accepted_post_commit_facts: privateFacts, ...publicHistoryFields } =
        retained.p_hand_row;
      expect(privateFacts.horse_accepted_terminal.observation.horseTurnClocks).toEqual(clocks);
      // The SQL history producer selects actual hand_history columns only;
      // this reserved envelope is copied separately into hand_atomic_commits.
      expect(JSON.stringify(publicHistoryFields)).not.toContain('startedAtMs');
      expect(JSON.stringify(publicHistoryFields.actions)).not.toContain('horseTurnClocks');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('preserves forced-post and return provenance in the accepted JSON and observation without changing money or order', async () => {
    const input = identityParams();
    const userId = input.actions[1].userId;
    const actions = [
      {
        seat: 1,
        userId,
        action: 'sb',
        amount: 1,
        stage: 'preflop',
        timestamp: 1000,
        dead: false,
        origin: 'forced' as const,
      },
      ...input.actions,
      {
        seat: 1,
        userId,
        action: 'return',
        amount: 10,
        stage: 'flop',
        timestamp: 1002,
        historyEvent: 'uncalled_bet_returned' as const,
      },
    ];
    const before = structuredClone(actions);
    acceptAtomicHand();
    await logHandHistory({ ...input, actions });
    const row = rpcCalls[0].args.p_hand_row as Record<string, unknown>;
    const persisted = row.actions as Array<Record<string, unknown>>;
    expect(persisted[0]).toEqual(actions[0]);
    expect(persisted.at(-1)).toEqual(actions.at(-1));
    expect(persisted.at(-1)).not.toHaveProperty('origin');
    expect(persisted[3].observationIdentity).toMatchObject({
      status: 'bound',
      actionOrdinal: 3,
      observationId: `${historyId}:3`,
    });
    expect(persisted.map(({ action, amount }) => ({ action, amount }))).toEqual(
      actions.map(({ action, amount }) => ({ action, amount }))
    );
    expect(row.pot_size).toBe(input.potSize);
    expect(row.rake_amount).toBe(input.rakeAmount);
    expect(mockObserveCompletedHand.mock.calls[0][0].actions).toEqual(persisted);
    expect(actions).toEqual(before);
  });

  it('preserves action-node metadata in the accepted row and worker payload without adding player cards', async () => {
    acceptAtomicHand();
    const publicNode = Object.freeze({
      version: 1 as const,
      status: 'unavailable' as const,
      reason: 'private_discard_choice' as const,
    });
    const input = atomicParams(GLOBAL_HAND + 810);
    const actions = input.actions.map((action) => ({
      ...action,
      publicNode,
      origin: 'forced' as const,
    }));
    await logHandHistory({ ...input, actions });
    const persisted = (rpcCalls[0].args.p_hand_row as Record<string, unknown>).actions;
    expect(persisted).toEqual(
      actions.map((action) => ({
        ...action,
        observationIdentity: {
          version: 1,
          status: 'unavailable',
          reason: 'missing_hand_identity',
        },
      }))
    );
    expect(mockObserveCompletedHand.mock.calls[0][0].actions).toEqual(persisted);
    expect(JSON.stringify(mockObserveCompletedHand.mock.calls[0][0].actions)).not.toMatch(
      /hole_cards|username|private-name/
    );
  });

  it('persists original action ordinals and sends the same bound identities after acceptance', async () => {
    const input = identityParams();
    acceptAtomicHand();
    await logHandHistory(input);
    const actions = (rpcCalls[0].args.p_hand_row as Record<string, any>).actions;
    expect(actions[0]).not.toHaveProperty('observationIdentity');
    expect(actions[1].observationIdentity).toMatchObject({
      status: 'unavailable',
      reason: 'non_voluntary_origin',
    });
    expect(actions[2].observationIdentity).toMatchObject({
      status: 'bound',
      handId: historyId,
      observationId: `${historyId}:2`,
      actionOrdinal: 2,
      sessionKey: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(mockObserveCompletedHand.mock.calls[0][0].actions).toEqual(actions);
    expect(mockObserveCompletedHand.mock.calls[0][0].committedHandId).toBe(historyId);
    const serialized = JSON.stringify(actions);
    expect(serialized).not.toMatch(/seat_joined_at|seat_id|username|hole_cards/);
    // Re-entry with a different worker/lease fence must not mint new evidence.
    acceptAtomicHand();
    input.atomicCommit.leaseGeneration = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    await logHandHistory(input);
    expect((rpcCalls[1].args.p_hand_row as Record<string, any>).actions).toEqual(actions);
    expect(mockObserveCompletedHand.mock.calls[1][0].committedHandId).toBe(historyId);
    expect(mockObserveCompletedHand.mock.calls[1][0].fence).not.toBe(
      mockObserveCompletedHand.mock.calls[0][0].fence
    );
  });

  it('keeps identities stable through lost-receipt retry and does not observe a pending hand', async () => {
    vi.useFakeTimers();
    try {
      const input = identityParams();
      atomicRpcResults = [
        { data: null, error: { message: 'response lost after commit' } },
        {
          data: { success: true, atomic_hand_commit: true, history_id: historyId, replay: true },
          error: null,
        },
      ];
      const pending = logHandHistory(input);
      await vi.advanceTimersByTimeAsync(0);
      const acceptedActions = structuredClone(
        (rpcCalls[0].args.p_hand_row as Record<string, any>).actions
      );
      expect(mockObserveCompletedHand).not.toHaveBeenCalled();
      input.seatGenerations.clear();
      input.actions[2].amount = 999;
      await vi.advanceTimersByTimeAsync(250);
      await expect(pending).resolves.toMatchObject({ settlementCommitted: true });
      expect(rpcCalls).toHaveLength(2);
      expect((rpcCalls[1].args.p_hand_row as Record<string, any>).actions).toEqual(acceptedActions);
      expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
      expect(mockObserveCompletedHand.mock.calls[0][0].actions).toEqual(acceptedActions);
      expect(mockObserveCompletedHand.mock.calls[0][0].committedHandId).toBe(historyId);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never observes bound identities from a rejected or mismatched atomic receipt', async () => {
    const input = identityParams();
    atomicRpcResults = [
      {
        data: {
          success: true,
          atomic_hand_commit: true,
          history_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        },
        error: null,
      },
    ];
    await expect(logHandHistory(input)).rejects.toThrow('receipt_identity_mismatch');
    expect(mockObserveCompletedHand).not.toHaveBeenCalled();
    expect(mockWakeHandProjection).not.toHaveBeenCalled();
  });

  it('overwrites supplied lineage and strips it from historical actions without a captured node', async () => {
    const input = identityParams();
    const observationIdentity = {
      version: 1 as const,
      status: 'bound' as const,
      handId: 'forged-hand',
      observationId: 'forged-observation',
      actionOrdinal: 999,
      sessionKey: 'forged-session',
    };
    acceptAtomicHand();
    await logHandHistory({
      ...input,
      actions: input.actions.map((a) => ({ ...a, observationIdentity })),
    });
    const actions = (rpcCalls[0].args.p_hand_row as Record<string, any>).actions;
    expect(actions[0]).not.toHaveProperty('observationIdentity');
    expect(actions[2].observationIdentity.observationId).toBe(`${historyId}:2`);
    expect(JSON.stringify(actions)).not.toContain('forged');
  });

  it('sends the exact immutable hand payload and accepted authority fence', async () => {
    acceptAtomicHand();
    const showdownReveal = [
      { user_id: 'u1', seat: 1, reveal_order: 0, mucked: false, hand_name: 'Pair' },
    ];
    const input = { ...atomicParams(GLOBAL_HAND + 800), showdownReveal };

    await logHandHistory(input);

    expect(mockGetLiveHorseDecisionWorker).toHaveBeenCalledTimes(1);
    expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
    expect(mockObserveCompletedHand).toHaveBeenCalledWith({
      generation: input.handNumber,
      fence: `${input.tableId}:${input.handNumber}:${leaseGeneration}:observe`,
      handKey: `${input.tableId}:${input.handNumber}`,
      committedHandId: historyId,
      actions: input.actions,
      bigBlind: input.bigBlind,
      showdown: showdownReveal,
      scope: 'holdem:hu',
      riverCallContext: { variant: 'nlh', boardCount: 1 },
    });
  });

  it.each(['plo8', 'nlh'])(
    'carries the actual split/multi-board category context for %s',
    async (variant) => {
      acceptAtomicHand();
      const input = {
        ...atomicParams(GLOBAL_HAND + 809),
        gameVariant: variant,
        communityCards2: ['Ah', 'Kh', 'Qh', 'Jh', 'Th'],
      };
      await logHandHistory(input);
      expect(mockObserveCompletedHand.mock.calls[0]![0]).toMatchObject({
        riverCallContext: { variant, boardCount: 2 },
      });
    }
  );

  it('returns after enqueue without waiting behind older worker FIFO jobs', async () => {
    acceptAtomicHand();
    const ack = deferred<{
      type: 'ACK';
      requestId: number;
      generation: number;
      fence: string;
      operation: 'OBSERVE_COMPLETED_HAND';
    }>();
    mockObserveCompletedHand.mockReturnValueOnce(ack.promise);
    const input = atomicParams(GLOBAL_HAND + 801);
    const result = await logHandHistory(input);
    expect(rpcCalls).toHaveLength(1);
    expect(result).toMatchObject({ handId: historyId, settlementCommitted: true });
    expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
    ack.resolve({
      type: 'ACK',
      requestId: 91,
      generation: input.handNumber,
      fence: `${input.tableId}:${input.handNumber}:${leaseGeneration}:observe`,
      operation: 'OBSERVE_COMPLETED_HAND',
    });
    await ack.promise;
  });

  it('reports a rejected observation without endangering the committed hand', async () => {
    acceptAtomicHand();
    const observationError = new Error('worker observation unavailable');
    mockObserveCompletedHand.mockRejectedValueOnce(observationError);

    const result = await logHandHistory(atomicParams(GLOBAL_HAND + 802));

    expect(result).toMatchObject({ handId: historyId, settlementCommitted: true });
    expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(mockReportError).toHaveBeenCalledWith(
        observationError,
        'HandHistory.horse_mind_observation_failed'
      )
    );
  });
});

describe('logHandHistory - accepted-hand transaction', () => {
  it('captures matched daily counts privately before acceptance and does not recount them afterward', async () => {
    drainHorseNets(10_000);
    drainHorsePlay(10_000);
    const base = obligationsParams(GLOBAL_HAND + 777);
    const input = {
      ...base,
      clubId: 'cccccccc-0000-4000-8000-000000000001',
      contributions: new Map([
        ['u1', 20],
        ['u2', 20],
      ]),
      holeCardsAll: new Map([
        [
          'u1',
          {
            seat: 1,
            cards: [
              { rank: 'A', suit: 'spades' },
              { rank: 'K', suit: 'hearts' },
            ],
          },
        ],
        [
          'u2',
          {
            seat: 2,
            cards: [
              { rank: 'Q', suit: 'spades' },
              { rank: 'J', suit: 'hearts' },
            ],
          },
        ],
      ]),
      roster: [
        { userId: 'u1', isHorse: true },
        { userId: 'u2', isHorse: true },
      ],
    };
    acceptAtomicHand();
    atomicRpcResults[0].data = {
      ...(atomicRpcResults[0].data as object),
      post_commit_obligations: true,
    };
    await logHandHistory(input);
    const row = retentionCalls[0].p_hand_row as any;
    const stats = row._accepted_post_commit_facts.stats_facts;
    expect(stats.horse_rollups.nets.map((r: any) => [r.horse_user_id, r.hands])).toEqual([
      ['u1', 1],
      ['u2', 1],
    ]);
    expect(stats.horse_rollups.play.map((r: any) => [r.horse_user_id, r.hands])).toEqual([
      ['u1', 1],
      ['u2', 1],
    ]);
    expect(stats.horse_rollups.nets[0].format).toBe('hu_cash');
    expect(row).not.toHaveProperty('horse_rollups');
    expect(drainHorseNets()).toEqual([]);
    expect(drainHorsePlay()).toEqual([]);
    expect(mockWakeHandProjection).toHaveBeenCalled();
    // The engine applies this hand's envelope next: the drain is told so
    // before it is woken, so it yields the row instead of racing for it.
    expect(mockClaimLocalPostCommitEnvelope).toHaveBeenCalledTimes(1);
    expect(mockClaimLocalPostCommitEnvelope.mock.invocationCallOrder[0]).toBeLessThan(
      mockWakeHandProjection.mock.invocationCallOrder[0]
    );
  });
  it('uses the one authoritative RPC and wakes projection only after its receipt is proved', async () => {
    atomicRpcResults = [
      {
        data: {
          success: true,
          atomic_hand_commit: true,
          history_id: historyId,
          replay: false,
        },
        error: null,
      },
    ];

    const input = { ...atomicParams(), handId: historyId.toUpperCase() };
    const result = await logHandHistory(input);

    expect(result).toMatchObject({
      handId: historyId,
      settlementCommitted: true,
    });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]).toMatchObject({
      fn: 'fn_ca_commit_hand_settlement',
      args: {
        p_table_id: input.tableId,
        p_hand_number: input.handNumber,
        p_stacks: input.atomicCommit.stacks,
        p_rake: 2,
        p_bbj: 0,
        p_ref: `hand:${input.handNumber}`,
        p_inflow: 0,
        p_instance_id: 'engine-instance-1',
        p_lease_generation: leaseGeneration,
      },
    });
    expect(rpcCalls[0].args.p_hand_row).toMatchObject({
      table_id: input.tableId,
      hand_number: input.handNumber,
    });
    expect(calls).toHaveLength(0);
    expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
    expect(mockObserveCompletedHand).toHaveBeenCalledWith({
      generation: input.handNumber,
      fence: `${input.tableId}:${input.handNumber}:${leaseGeneration}:observe`,
      handKey: `${input.tableId}:${input.handNumber}`,
      committedHandId: historyId,
      actions: input.actions,
      bigBlind: input.bigBlind,
      showdown: null,
      scope: 'holdem:hu',
      riverCallContext: { variant: 'nlh', boardCount: 1 },
    });
    const emitted = mockObserveCompletedHand.mock.calls[0]![0];
    expect(
      horseCompletedHandKey({
        generation: emitted.generation,
        fence: emitted.fence,
        handKey: emitted.handKey,
        committedHandId: emitted.committedHandId,
        bigBlind: emitted.bigBlind,
        actions: emitted.actions,
      })
    ).toBe(`${input.tableId}:${input.handNumber}:${leaseGeneration}`);
    expect(mockWakeHandProjection).toHaveBeenCalledTimes(1);
    // No envelope in this commit: nothing for the drain to yield to.
    expect(mockClaimLocalPostCommitEnvelope).not.toHaveBeenCalled();
  });

  it('replays one byte-identical obligations-aware request after a lost response', async () => {
    vi.useFakeTimers();
    try {
      const input = obligationsParams();
      atomicRpcResults = [
        { data: null, error: { message: 'response body timed out after commit' } },
        {
          data: {
            success: true,
            atomic_hand_commit: true,
            history_id: historyId,
            replay: true,
            post_commit_obligations: true,
          },
          error: null,
        },
      ];

      const pending = logHandHistory(input);
      await vi.advanceTimersByTimeAsync(250);
      const result = await pending;

      expect(result).toMatchObject({ handId: historyId, settlementCommitted: true });
      expect(rpcCalls).toHaveLength(2);
      expect(rpcCalls[1]).toEqual(rpcCalls[0]);
      expect(retentionCalls).toHaveLength(1);
      expect(retentionCalls[0]).toMatchObject({
        p_post_commit_obligations: input.atomicCommit.postCommitObligations,
        p_hand_row: {
          _accepted_post_commit_facts: input.atomicCommit.acceptedPostCommitFacts,
        },
      });
      expect(rpcCalls[0]).toEqual({
        fn: 'fn_ca_commit_hand_submission',
        args: {
          p_submission_id: historyId,
          p_instance_id: 'engine-instance-1',
          p_lease_generation: leaseGeneration,
        },
      });
      expect(input.assertLeaseAuthority).toHaveBeenCalledTimes(3);
      expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
      expect(mockWakeHandProjection).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses an obligations request with no independently accepted facts before any RPC', async () => {
    const input = obligationsParams(GLOBAL_HAND + 601);
    delete (input.atomicCommit as { acceptedPostCommitFacts?: unknown }).acceptedPostCommitFacts;

    await expect(logHandHistory(input)).rejects.toThrow(
      /atomic hand commit refused \(post_commit_facts_missing\)/
    );
    expect(rpcCalls).toHaveLength(0);
    expect(mockWakeHandProjection).not.toHaveBeenCalled();
    expect(mockObserveCompletedHand).not.toHaveBeenCalled();
  });

  it('does not accept an ordinary hand receipt for the obligations-aware door', async () => {
    atomicRpcResults = [
      {
        data: {
          success: true,
          atomic_hand_commit: true,
          history_id: historyId,
          replay: false,
        },
        error: null,
      },
    ];

    await expect(logHandHistory(obligationsParams(GLOBAL_HAND + 602))).rejects.toThrow(
      /atomic hand commit refused \(missing_post_commit_receipt\)/
    );
    expect(rpcCalls).toHaveLength(1);
    expect(mockWakeHandProjection).not.toHaveBeenCalled();
  });

  it('fails closed on a semantic refusal without an alternate writer or projection wake', async () => {
    const input = atomicParams(GLOBAL_HAND + 501);
    atomicRpcResults = [
      {
        data: {
          success: false,
          reason: 'payload_mismatch',
          error: 'the accepted payload is immutable',
        },
        error: null,
      },
    ];

    await expect(logHandHistory(input)).rejects.toThrow(
      /atomic hand commit refused \(payload_mismatch\)/
    );

    expect(rpcCalls).toHaveLength(1);
    expect(calls).toHaveLength(0);
    expect(mockWakeHandProjection).not.toHaveBeenCalled();
  });

  it('rejects a malformed success response as a semantic refusal and never projects it', async () => {
    atomicRpcResults = [
      {
        data: {
          success: true,
          atomic_hand_commit: true,
          history_id: 'not-a-durable-receipt',
        },
        error: null,
      },
    ];

    await expect(logHandHistory(atomicParams(GLOBAL_HAND + 502))).rejects.toThrow(
      /atomic hand commit refused \(invalid_receipt\)/
    );
    expect(rpcCalls).toHaveLength(1);
    expect(mockWakeHandProjection).not.toHaveBeenCalled();
  });

  it('retries only an ambiguous transport response with the identical payload', async () => {
    atomicRpcResults = [
      { data: null, error: { message: 'connection reset after commit' } },
      {
        data: {
          success: true,
          atomic_hand_commit: true,
          history_id: historyId,
          replay: true,
        },
        error: null,
      },
    ];
    const input = atomicParams(GLOBAL_HAND + 503);

    const result = await logHandHistory(input);

    expect(result.settlementCommitted).toBe(true);
    expect(result.handId).toBe(historyId);
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[0].args).toEqual(rpcCalls[1].args);
    expect(mockWakeHandProjection).toHaveBeenCalledTimes(1);
  });

  it('holds an immutable purchase payload while a lost response is retried', async () => {
    vi.useFakeTimers();
    try {
      const input = obligationsParams();
      atomicRpcResults = [
        { data: null, error: { message: 'response lost after commit' } },
        {
          data: {
            success: true,
            atomic_hand_commit: true,
            history_id: historyId,
            post_commit_obligations: true,
            replay: true,
          },
          error: null,
        },
      ];
      const pending = logHandHistory(input);
      await vi.advanceTimersByTimeAsync(0);
      const accepted = structuredClone(retentionCalls[0]);
      input.atomicCommit.stacks[0].stack = 999;
      input.atomicCommit.acceptedPostCommitFacts.contributions.u1 = 999;
      input.atomicCommit.postCommitObligations.time_banks[0].uses_remaining = 999;
      await vi.advanceTimersByTimeAsync(250);
      await expect(pending).resolves.toMatchObject({ settlementCommitted: true });
      expect(rpcCalls).toHaveLength(2);
      expect(retentionCalls).toHaveLength(1);
      expect(retentionCalls[0]).toEqual(accepted);
      expect(rpcCalls[1].args).toEqual(rpcCalls[0].args);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not accept a valid receipt for a different requested hand UUID', async () => {
    atomicRpcResults = [
      {
        data: { success: true, atomic_hand_commit: true, history_id: historyId },
        error: null,
      },
    ];
    const input = { ...atomicParams(), handId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
    await expect(logHandHistory(input)).rejects.toThrow(
      /atomic hand commit refused \(receipt_identity_mismatch\)/
    );
    expect(rpcCalls).toHaveLength(1);
    expect(mockWakeHandProjection).not.toHaveBeenCalled();
    expect(mockObserveCompletedHand).not.toHaveBeenCalled();
  });

  it('refuses incomplete or malformed generation authority before any RPC', async () => {
    const incomplete = atomicParams(GLOBAL_HAND + 504);
    delete (incomplete.atomicCommit as { leaseGeneration?: string }).leaseGeneration;
    await expect(logHandHistory(incomplete)).rejects.toThrow(
      /atomic hand commit refused \(incomplete_lease_authority\)/
    );

    const malformed = atomicParams(GLOBAL_HAND + 505);
    malformed.atomicCommit.leaseGeneration = 'not-a-uuid';
    await expect(logHandHistory(malformed)).rejects.toThrow(
      /atomic hand commit refused \(invalid_lease_authority\)/
    );
    expect(rpcCalls).toHaveLength(0);
  });

  it('persists Daily Missions facts inside the authoritative hand payload', async () => {
    acceptAtomicHand();
    const dailyMissionEvents = [
      {
        user_id: 'u1',
        amounts: { hands_played: 1, hands_won: 1 },
        magnitudes: { biggest_pot: 40 },
        values: { big_pots: [20, 40] },
      },
    ];

    await logHandHistory({
      ...atomicParams(GLOBAL_HAND + 506),
      dailyMissionEvents,
    });

    expect(rpcCalls).toHaveLength(1);
    expect((rpcCalls[0].args.p_hand_row as Record<string, unknown>).daily_mission_events).toEqual(
      dailyMissionEvents
    );
  });

  it('persists RIT boards in the same authoritative hand payload', async () => {
    acceptAtomicHand();
    const ritBoards = [
      ['2c', '3d', '4h', '5s', '6c'],
      ['7c', '8d', '9h', 'Ts', 'Jc'],
    ];

    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 507), ritBoards });

    expect(rpcCalls).toHaveLength(1);
    expect((rpcCalls[0].args.p_hand_row as Record<string, unknown>).rit_boards).toEqual(ritBoards);
  });

  it('persists the kill_pot record in the same authoritative hand payload, and only when present', async () => {
    // KILL POTS (rule manifest kill-v1): the pending kill is restored from the
    // trigger hand's own row, so it must travel inside the atomic commit.
    acceptAtomicHand();
    const killPot = {
      rule_version: 'kill-v1' as const,
      kill_hand: null,
      next_kill: {
        killer_user_id: 'u1',
        killer_seat: 1,
        mode: 'full' as const,
        multiplier: '2/1',
        threshold_bb: 10,
        threshold_amount: 20,
        contested_total: 40,
        trigger_hand_id: historyId,
        trigger_hand_number: GLOBAL_HAND + 508,
        chained: false,
        scoop: { winner: 'u1', pots: 1, awards: 1, boards: [1], low_awards: 0 },
      },
      cancelled: null,
    };
    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 508), killPot });
    expect(rpcCalls).toHaveLength(1);
    const row = rpcCalls[0].args.p_hand_row as Record<string, unknown>;
    expect(row.kill_pot).toEqual(killPot);
    // The base blinds stay on the row; the BBJ commit check requires them.
    expect(row.small_blind).toBe(1);
    expect(row.big_blind).toBe(2);

    rpcCalls.length = 0;
    acceptAtomicHand();
    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 509), killPot: null });
    expect('kill_pot' in (rpcCalls[0].args.p_hand_row as Record<string, unknown>)).toBe(false);
  });

  it('names the serving engine build on the same authoritative hand payload, and only a full SHA', async () => {
    // hand_history.engine_build (20261118073245): one short text on the row the
    // accepted-hand transaction already carries, never a second write.
    const sha = 'ab12'.repeat(10);
    try {
      vi.stubEnv('GIT_COMMIT_SHA', sha.toUpperCase());
      acceptAtomicHand();
      await logHandHistory(atomicParams(GLOBAL_HAND + 510));
      expect(rpcCalls).toHaveLength(1);
      expect(rpcCalls[0].fn).toBe('fn_ca_commit_hand_settlement');
      expect((rpcCalls[0].args.p_hand_row as Record<string, unknown>).engine_build).toBe(sha);
      expect(calls.filter((c) => c.table === 'hand_history')).toHaveLength(0);

      // A short SHA or a bare ENGINE_VERSION is not release authority: no key, column stays NULL.
      for (const env of [
        { GIT_COMMIT_SHA: 'ab12ab12' },
        { GIT_COMMIT_SHA: '', ENGINE_VERSION: 'local' },
      ]) {
        rpcCalls.length = 0;
        vi.stubEnv('GIT_COMMIT_SHA', env.GIT_COMMIT_SHA);
        if ('ENGINE_VERSION' in env) vi.stubEnv('ENGINE_VERSION', env.ENGINE_VERSION);
        acceptAtomicHand();
        await logHandHistory(atomicParams(GLOBAL_HAND + 511));
        expect(rpcCalls).toHaveLength(1);
        expect('engine_build' in (rpcCalls[0].args.p_hand_row as Record<string, unknown>)).toBe(
          false
        );
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('persists the cadence record in the same authoritative hand payload, and only when present', async () => {
    acceptAtomicHand();
    const cashBustCadence = { hold_ms: 1850, rest_ms: 1500, rebuy_pause_ms: 3420 };
    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 510), cadence: cashBustCadence });
    expect(rpcCalls).toHaveLength(1);
    expect((rpcCalls[0].args.p_hand_row as Record<string, unknown>).cadence).toEqual(
      cashBustCadence
    );

    rpcCalls.length = 0;
    acceptAtomicHand();
    const ritCadence = { hold_ms: 18950, rest_ms: 1500, rebuy_pause_ms: 0, rit_reveal_ms: 17100 };
    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 511), cadence: ritCadence });
    expect((rpcCalls[0].args.p_hand_row as Record<string, unknown>).cadence).toEqual(ritCadence);

    rpcCalls.length = 0;
    acceptAtomicHand();
    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 512), cadence: null });
    expect('cadence' in (rpcCalls[0].args.p_hand_row as Record<string, unknown>)).toBe(false);
  });

  it('stores an anonymous table hand with seat names and the anonymous stamp, user ids unchanged', async () => {
    // tables.is_anonymous: the felt showed `Player <seat>`; the stored roster
    // says the same and carries the hand's own stamp. Horses are players: the
    // roster is scrubbed uniformly, with no horse branch.
    acceptAtomicHand();
    await logHandHistory({
      ...atomicParams(GLOBAL_HAND + 520),
      anonymous: true,
      roster: [
        { userId: 'u1', isHorse: false },
        { userId: 'u2', isHorse: true },
      ],
    });
    expect(rpcCalls).toHaveLength(1);
    const row = rpcCalls[0].args.p_hand_row as Record<string, unknown>;
    expect(row.players).toEqual([
      { userId: 'u1', username: 'Player 1', seat: 1, stack: 100, cards: [], anonymous: true },
      { userId: 'u2', username: 'Player 2', seat: 2, stack: 100, cards: [], anonymous: true },
    ]);
    expect(JSON.stringify(row)).not.toMatch(/"username":"[AB]"/);
    // Every id the platform keys on survives: winners, actions, the stack commit.
    expect(row.winners).toEqual([{ userId: 'u1', amount: 38 }]);
    expect((row.actions as Array<{ userId: string }>).map((a) => a.userId)).toEqual(['u1', 'u2']);
  });

  it('leaves an ordinary table hand byte-identical: real names, no stamp', async () => {
    for (const anonymous of [undefined, false]) {
      rpcCalls.length = 0;
      acceptAtomicHand();
      await logHandHistory({ ...atomicParams(GLOBAL_HAND + 521), anonymous });
      const row = rpcCalls[0].args.p_hand_row as Record<string, unknown>;
      expect(row.players).toEqual(params().players);
      expect(JSON.stringify(row.players)).not.toContain('anonymous');
    }
  });
});

describe('logHandHistory - per-hand option receipts (ca_horse_hand_receipts)', () => {
  const RECEIPTS = {
    'cashDefenceTrimColdCalls:call>fold': 2,
    'holdemTournamentAllInCallIsPriced:fold>call': 1,
  };
  const withPerson = [
    { userId: 'u1', isHorse: false },
    { userId: 'u2', isHorse: true },
  ];
  const allHorses = [
    { userId: 'u1', isHorse: true },
    { userId: 'u2', isHorse: true },
  ];
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('writes one row per receipt after the commit, for a hand a person was dealt into', async () => {
    acceptAtomicHand();
    const clock = { startedAt: 1_764_000_000_000, endedAt: 1_764_000_060_000 };
    const result = await logHandHistory({
      ...atomicParams(GLOBAL_HAND + 520),
      ...clock,
      roster: withPerson,
      horseOptionReceipts: RECEIPTS,
    });
    await settle();
    expect(result.handId).toBe(historyId);
    expect(receiptWrites).toHaveLength(1);
    expect(receiptWrites[0].options).toEqual({
      onConflict: 'hand_id,receipt',
      ignoreDuplicates: true,
    });
    expect(receiptWrites[0].rows).toEqual([
      { hand_id: historyId, receipt: 'cashDefenceTrimColdCalls:call>fold', decisions: 2 },
      { hand_id: historyId, receipt: 'holdemTournamentAllInCallIsPriced:fold>call', decisions: 1 },
    ]);
    // A row is three fields: the hand, the receipt text and a count. No card can be in it.
    for (const row of receiptWrites[0].rows)
      expect(Object.keys(row).sort()).toEqual(['decisions', 'hand_id', 'receipt']);
    // The write follows the hand's own commit, and the committed request is the one a hand with no
    // receipts sends: the receipts are not part of the hand row or its hash.
    const withReceipts = JSON.stringify(rpcCalls[0].args);
    expect(withReceipts).not.toContain('cashDefenceTrimColdCalls');
    rpcCalls.length = 0;
    acceptAtomicHand();
    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 520), ...clock, roster: withPerson });
    expect(JSON.stringify(rpcCalls[0].args)).toBe(withReceipts);
  });

  it('never writes for an all-Horse hand, an unknown roster, an empty count or an uncommitted hand', async () => {
    acceptAtomicHand();
    await logHandHistory({
      ...atomicParams(GLOBAL_HAND + 521),
      roster: allHorses,
      horseOptionReceipts: RECEIPTS,
    });
    acceptAtomicHand();
    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 522), horseOptionReceipts: RECEIPTS });
    acceptAtomicHand();
    await logHandHistory({
      ...atomicParams(GLOBAL_HAND + 523),
      roster: withPerson,
      horseOptionReceipts: {},
    });
    acceptAtomicHand();
    await logHandHistory({ ...atomicParams(GLOBAL_HAND + 524), roster: withPerson });
    // A refused commit: the save throws as it always did, and nothing is written for a hand that is not there.
    atomicRpcResults = [{ data: { success: false, reason: 'refused_for_test' }, error: null }];
    await expect(
      logHandHistory({
        ...atomicParams(GLOBAL_HAND + 525),
        roster: withPerson,
        horseOptionReceipts: RECEIPTS,
      })
    ).rejects.toThrow(/atomic hand commit refused/);
    await settle();
    expect(receiptWrites).toEqual([]);
    expect(calls.map((c) => c.table)).not.toContain('ca_horse_hand_receipts');
  });

  it('a text that is not exactly an option and two action kinds is never sent', async () => {
    acceptAtomicHand();
    await logHandHistory({
      ...atomicParams(GLOBAL_HAND + 526),
      roster: withPerson,
      horseOptionReceipts: {
        'cashDefenceTrimColdCalls:AsKd>fold': 1,
        'cashDefenceTrimColdCalls:call>fold:0.62': 1,
        'someOtherOption:call>fold': 1,
        'holdemTournamentAllInCallIsPriced:fold>all_in': 3,
      },
    });
    await settle();
    expect(receiptWrites.map((w) => w.rows)).toEqual([
      [
        {
          hand_id: historyId,
          receipt: 'holdemTournamentAllInCallIsPriced:fold>all_in',
          decisions: 3,
        },
      ],
    ]);
  });

  it.each([
    [
      'refuses the write',
      { error: { message: 'relation "ca_horse_hand_receipts" does not exist' } },
    ],
    ['throws', new Error('fetch failed')],
    ['never answers', 'hang' as const],
  ])('the hand save neither fails nor waits when the table %s', async (_name, reply) => {
    receiptWriteReply = reply;
    acceptAtomicHand();
    const result = await logHandHistory({
      ...atomicParams(GLOBAL_HAND + 527),
      roster: withPerson,
      horseOptionReceipts: RECEIPTS,
    });
    expect(result).toMatchObject({ handId: historyId, settlementCommitted: true });
    await settle();
    expect(receiptWrites).toHaveLength(1);
    // A lost receipt is one throttled line, never a hand-save error.
    expect(
      mockReportError.mock.calls.filter((c) => String(c[1]).includes('HorseHandReceipts'))
    ).toEqual([]);
    if (reply !== 'hang')
      expect(mockReportThrottled).toHaveBeenCalledWith(
        'HorseHandReceipts.write_failed',
        expect.stringContaining('hand option receipts not written')
      );
  });
});

describe('buildHandHistoryTiers (Bible V8 §2.18, derived not stored)', () => {
  // It must consume a row exactly as hand_history STORES it (snake_case). The
  // first version took the settlement input shape (camelCase) while its own doc
  // said to call it with a stored row, so it could not be called the documented
  // way at all — and the test used the settlement shape too, baking the mistake
  // in where it could never be caught.
  const storedRow = {
    id: 'hh-1',
    table_id: '11111111-1111-1111-1111-111111111111',
    tournament_id: null,
    hand_number: GLOBAL_HAND,
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    pot_size: 40,
    rake_amount: 2,
    bbj_amount: 0,
    community_cards: ['As', 'Kd', '7c'],
    button_seat: 3,
    created_at: '2026-08-20T00:00:00.000Z',
    hole_cards: {
      u1: [
        { rank: 'A', suit: 'spades' },
        { rank: 'K', suit: 'hearts' },
      ],
    },
    winners: [{ userId: 'u1', amount: 38, hand: { name: 'Two Pair', ranking: 3 } }],
    // NOTE: stack here is the POST-settlement stack — u1 has already been paid.
    players: [
      { userId: 'u1', username: 'A', seat: 1, stack: 118 },
      { userId: 'u2', username: 'B', seat: 2, stack: 80 },
    ],
    actions: [
      { seat: 1, userId: 'u1', action: 'bet', amount: 20, stage: 'flop' },
      { seat: 2, userId: 'u2', action: 'call', amount: 20, stage: 'flop' },
      { seat: 2, userId: 'u2', action: 'fold', stage: 'river' },
    ],
  };

  it('produces all four tiers from a stored row', () => {
    const tiers = buildHandHistoryTiers(storedRow);

    expect(tiers.raw_events).toHaveLength(3);
    expect(tiers.raw_events[0]).toMatchObject({ seq: 0, seat: 1, action: 'bet', amount: 20 });
    expect(tiers.audit_log).toMatchObject({
      hand_number: GLOBAL_HAND,
      pot_size: 40,
      rake: 2,
      button_seat: 3,
    });
    expect(tiers.audit_log.went_to_showdown).toBe(true);
    expect(tiers.player_summaries).toHaveLength(2);
    // Tier 4 is the other three plus the showdown material — which is exactly
    // why storing it would have tripled the largest payload on the platform.
    expect(tiers.dispute_review.raw_events).toEqual(tiers.raw_events);
    expect(tiers.dispute_review.player_summaries).toEqual(tiers.player_summaries);
    expect(tiers.dispute_review.revealed_hole_cards).toHaveProperty('u1');
  });

  it('does NOT call the stored stack a starting stack - it is post-settlement', () => {
    const [winner] = buildHandHistoryTiers(storedRow).player_summaries;
    // Settlement mutates SeatedPlayer.stack in place before the row is written,
    // so 118 already includes the 38 that was just won.
    expect(winner.stackAfterSettlement).toBe(118);
    expect(winner.stackBeforePayout).toBe(80);
    expect(winner).not.toHaveProperty('startStack');
  });

  it('reports what a player won GROSS and what they actually netted', () => {
    const [winner, loser] = buildHandHistoryTiers(storedRow).player_summaries;
    // The old field was called netResult and held the gross award, with every
    // loser reading 0 rather than their loss.
    expect(winner.amountWon).toBe(38);
    expect(winner.contributed).toBe(20);
    expect(winner.net).toBe(18);
    expect(loser.amountWon).toBe(0);
    expect(loser.contributed).toBe(20);
    expect(loser.net).toBe(-20);
    // Blinds and antes are not in the action log, and it says so rather than
    // quietly pretending the number is complete.
    expect(winner.contributedIncludesBlinds).toBe(false);
  });

  it('treats a raise as a level, not as chips added', () => {
    // bet 10 then raise-to 30 on the same street is 30 in, not 40.
    const tiers = buildHandHistoryTiers({
      ...storedRow,
      winners: [],
      actions: [
        { seat: 1, userId: 'u1', action: 'bet', amount: 10, stage: 'flop' },
        { seat: 1, userId: 'u1', action: 'raise', amount: 30, stage: 'flop' },
      ],
    });
    expect(tiers.player_summaries[0].contributed).toBe(30);
  });

  it('survives a row with null player/action/winner columns', () => {
    const tiers = buildHandHistoryTiers({
      table_id: 't',
      hand_number: GLOBAL_HAND,
      game_variant: 'nlh',
      small_blind: 1,
      big_blind: 2,
      pot_size: 0,
      rake_amount: 0,
      players: null,
      actions: null,
      winners: null,
    });
    expect(tiers.raw_events).toEqual([]);
    expect(tiers.player_summaries).toEqual([]);
    expect(tiers.audit_log.player_count).toBe(0);
  });
});

describe('cash multi-board history keeps exact paid pot slices', () => {
  it.each(['bomb', 'RIT'] as const)(
    'writes %s board/pot shares in the same immutable hand payload',
    async (kind) => {
      acceptAtomicHand();
      const awards = [
        { userId: 'u1', amount: 10.01, potIndex: 0, board: 1, low: false },
        { userId: 'u1', amount: 5, potIndex: 1, board: 1, low: false },
        { userId: 'u2', amount: 7.99, potIndex: 1, board: 2, low: true },
      ];
      const byBoard = [
        {
          board: 1,
          userId: 'u1',
          amount: 15.01,
          pots: [
            { index: 0, amount: 10.01 },
            { index: 1, amount: 5 },
          ],
        },
        { board: 2, userId: 'u2', amount: 7.99, low: true, pots: [{ index: 1, amount: 7.99 }] },
      ];
      const input = {
        ...atomicParams(),
        tournamentId: undefined,
        ...(kind === 'bomb'
          ? {
              bombPot: { variant: 'plo8', board_count: 2, ante_amount: 4, trigger_reason: 'timed' },
            }
          : { ritBoards: [['2c', '3d', '4h', '5s', '6c']] }),
        pots: [
          { index: 0, amount: 11, eligible: ['u1', 'u2'] },
          { index: 1, amount: 14, eligible: ['u1', 'u2'] },
        ],
        perPotAwards: awards,
        winnersByBoard: byBoard,
      };
      await logHandHistory(input);
      const row = rpcCalls[0].args.p_hand_row as any;
      expect(row.winners_by_board).toEqual(byBoard);
      expect(row.pots.flatMap((p: any) => p.awards)).toEqual(awards);
      expect(row.winners).toEqual(input.winners);
    }
  );
});

describe('tournament bounty history keeps each winning pot', () => {
  it('persists the exact side-pot winner even when the paid total is merged into the main pot', async () => {
    const input = {
      ...atomicParams(),
      handId: historyId,
      winners: [{ userId: 'u1', amount: 600, potIndex: 0 }],
      players: [
        { userId: 'u1', username: 'Winner', seat: 1, stack: 600, cards: [] },
        { userId: 'u2', username: 'Short', seat: 2, stack: 0, cards: [] },
        { userId: 'u3', username: 'Busted', seat: 3, stack: 0, cards: [] },
      ],
      pots: [
        { index: 0, amount: 300, eligible: ['u1', 'u2', 'u3'] },
        { index: 1, amount: 300, eligible: ['u1', 'u3'] },
      ],
      perPotAwards: [
        { userId: 'u1', amount: 300, potIndex: 0, low: false },
        { userId: 'u1', amount: 300, potIndex: 1, low: false },
      ],
    };
    atomicRpcResults = [
      {
        data: { success: true, atomic_hand_commit: true, history_id: historyId, replay: false },
        error: null,
      },
    ];
    await logHandHistory(input);
    const row = rpcCalls[0].args.p_hand_row as any;
    expect(row.winners).toEqual(input.winners);
    expect(row.pots[1].awards).toEqual([input.perPotAwards[1]]);
    const result = persistedKnockoutEvidence(
      {
        success: true,
        table_id: input.tableId,
        hand_number: input.handNumber,
        written: { u1: 600, u2: 0, u3: 0 },
      },
      row,
      'u3'
    );
    expect(result).toMatchObject({
      ready: true,
      attribution: { potIndex: 1, claimants: [{ userId: 'u1', weight: 1 }] },
    });
  });
});

/** PREPARED / UNEXECUTED diagnostic prerequisite laws. Synthetic receipt
 * extensions below are NOT a new producer return contract. Existing scalar
 * reason/error/transport text remains outside this narrow redaction scope. */
abstract class PrivateReceiptRetryProbe extends ServerTableEngineBase {
  static rolledBackRetryable(error: unknown): boolean {
    return this.isRolledBackSerializationRefusal(error);
  }
}
async function rejectedPrivateReceipt(data: Record<string, unknown>): Promise<Error> {
  atomicRpcResults = [{ data, error: null }];
  return logHandHistory(atomicParams(GLOBAL_HAND + 900)).then(
    () => {
      throw new Error('fixture unexpectedly accepted');
    },
    (error) => {
      expect(error).toBeInstanceOf(Error);
      return error as Error;
    }
  );
}
const privateReceiptExtensions = [
  {
    // P14.2: the door's real private field name, with a malformed body.
    name: 'accepted-roster',
    value: {
      accepted_roster: {
        version: 1,
        status: 'captured',
        roster: {
          actors: [
            {
              userId: 'SYNTHETIC_PRIVATE_ACTOR',
              classification: 'SYNTHETIC_PRIVATE_CLASSIFICATION',
            },
          ],
        },
      },
    },
  },
  {
    name: 'financial-request',
    value: {
      request: {
        stacks: [
          {
            user_id: 'SYNTHETIC_PRIVATE_PLAYER',
            stack: 123456.78,
            seat_joined_at: 'SYNTHETIC_PRIVATE_GENERATION',
          },
        ],
      },
      written: { SYNTHETIC_PRIVATE_PLAYER: 123456.78 },
    },
  },
  {
    name: 'arbitrary-nested-extension',
    value: {
      future: {
        nested: [
          {
            payloadText: 'SYNTHETIC_PRIVATE_PAYLOAD',
            profile: { secret: 'SYNTHETIC_PRIVATE_PROFILE' },
          },
        ],
      },
    },
  },
];
describe('prepared whole-receipt diagnostic redaction', () => {
  for (const extension of privateReceiptExtensions) {
    it(`invalid success never serializes nested ${extension.name}`, async () => {
      const error = await rejectedPrivateReceipt({
        success: true,
        atomic_hand_commit: true,
        history_id: 'invalid-history-id',
        ...extension.value,
      });
      expect(error.message).toBe('atomic hand commit refused (invalid_receipt)');
      expect(error.message).not.toContain('SYNTHETIC_PRIVATE');
      expect(rpcCalls).toHaveLength(1);
      expect(calls).toEqual([]);
      expect(mockWakeHandProjection).not.toHaveBeenCalled();
      expect(mockObserveCompletedHand).not.toHaveBeenCalled();
      expect(PrivateReceiptRetryProbe.rolledBackRetryable(error)).toBe(false);
    });
    it(`refusal without scalar error never serializes nested ${extension.name}`, async () => {
      const error = await rejectedPrivateReceipt({
        success: false,
        reason: 'payload_mismatch',
        ...extension.value,
      });
      expect(error.message).toBe(
        'atomic hand commit refused (payload_mismatch): receipt_detail_redacted'
      );
      expect(error.message).not.toContain('SYNTHETIC_PRIVATE');
      expect(rpcCalls).toHaveLength(1);
      expect(calls).toEqual([]);
      expect(mockWakeHandProjection).not.toHaveBeenCalled();
      expect(mockObserveCompletedHand).not.toHaveBeenCalled();
      expect(PrivateReceiptRetryProbe.rolledBackRetryable(error)).toBe(false);
    });
  }
  it('keeps the existing scalar SQL error text while omitting unrelated nested receipt details', async () => {
    const error = await rejectedPrivateReceipt({
      success: false,
      reason: 'payload_mismatch',
      error: 'the accepted payload is immutable',
      ...privateReceiptExtensions[0]!.value,
    });
    expect(error.message).toBe(
      'atomic hand commit refused (payload_mismatch): the accepted payload is immutable'
    );
    expect(error.message).not.toContain('SYNTHETIC_PRIVATE');
    expect(rpcCalls).toHaveLength(1);
  });
  for (const reason of ['rolled_back', 'atomic_hand_rolled_back']) {
    for (const cause of [
      'F06_RETRY_CANONICAL_LANE',
      'could not serialize access due to concurrent update',
      'deadlock detected',
    ]) {
      it(`preserves outer rollback retry classification for ${reason}/${cause}`, async () => {
        const error = await rejectedPrivateReceipt({
          success: false,
          reason,
          error: cause,
          ...privateReceiptExtensions[1]!.value,
        });
        expect(error.message).toBe(`atomic hand commit refused (${reason}): ${cause}`);
        expect(PrivateReceiptRetryProbe.rolledBackRetryable(error)).toBe(true);
        // The inner writer still throws the same semantic category immediately;
        // only the existing outer settlement lane owns retrying this rollback.
        expect(rpcCalls).toHaveLength(1);
        expect(mockObserveCompletedHand).not.toHaveBeenCalled();
      });
    }
  }
  it('does not turn a deterministic rollback into an outer retry', async () => {
    const error = await rejectedPrivateReceipt({
      success: false,
      reason: 'rolled_back',
      error: 'conservation violation',
    });
    expect(PrivateReceiptRetryProbe.rolledBackRetryable(error)).toBe(false);
    expect(rpcCalls).toHaveLength(1);
  });
  it('does not turn a nonrollback refusal with transient text into a rollback', async () => {
    const error = await rejectedPrivateReceipt({
      success: false,
      reason: 'payload_mismatch',
      error: 'deadlock detected',
    });
    expect(PrivateReceiptRetryProbe.rolledBackRetryable(error)).toBe(false);
    expect(rpcCalls).toHaveLength(1);
  });
  it('keeps the unknown refusal category when reason and scalar error are absent', async () => {
    const error = await rejectedPrivateReceipt({
      success: false,
      ...privateReceiptExtensions[2]!.value,
    });
    expect(error.message).toBe('atomic hand commit refused (unknown): receipt_detail_redacted');
    expect(rpcCalls).toHaveLength(1);
    expect(mockObserveCompletedHand).not.toHaveBeenCalled();
  });
  it('preserves accepted receipt data and the existing private observation shape', async () => {
    const receipt = {
      success: true,
      atomic_hand_commit: true,
      history_id: historyId,
      replay: true,
      ...privateReceiptExtensions[0]!.value,
      ...privateReceiptExtensions[1]!.value,
    };
    atomicRpcResults = [{ data: receipt, error: null }];
    const response = await logHandHistory(atomicParams(GLOBAL_HAND + 901));
    expect(response).toEqual({
      handId: historyId,
      settlementCommitted: true,
      stackResult: receipt,
    });
    expect(rpcCalls).toHaveLength(1);
    expect(mockWakeHandProjection).toHaveBeenCalledTimes(1);
    expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
    // P14.2: the receipt's accepted_roster is malformed here, so the hand is
    // observed without a roster and the refusal is reported by name only.
    expect(mockObserveCompletedHand.mock.calls[0]![0]).not.toHaveProperty('acceptedActorRoster');
    expect(mockReportError).toHaveBeenCalledWith(
      new Error('accepted_roster_shape_invalid'),
      'HandHistory.accepted_roster_unusable',
      { tableId: '11111111-1111-1111-1111-111111111111', handNumber: GLOBAL_HAND + 901 }
    );
    expect(JSON.stringify(mockReportError.mock.calls)).not.toContain('SYNTHETIC_PRIVATE');
  });
});

/**
 * P14.2: THE ACCEPTED ROSTER RIDES THE PRIVATE OBSERVATION, NEVER THE MONEY.
 * The door returns `accepted_roster` on its success receipt. Only a captured
 * capsule bound to this exact hand reaches observeCompletedHand; every other
 * shape observes without one, and none of them changes what logHandHistory
 * returns or makes it throw.
 */
describe('logHandHistory - accepted actor roster from the settlement door', () => {
  const TABLE = '11111111-1111-1111-1111-111111111111';
  const PAYLOAD_HASH = 'e'.repeat(64);
  const horse = '20000000-0000-4000-8000-000000000001';
  const human = '20000000-0000-4000-8000-000000000002';
  const capsule = (handNumber: number) => ({
    version: 1,
    basis: 'profiles_read_in_acceptance_transaction',
    tableId: TABLE,
    handId: historyId,
    handNumber,
    capturedAt: '2026-10-06T22:00:00.123456Z',
    actors: [
      {
        userId: horse,
        seat: 2,
        seatId: '30000000-0000-4000-8000-000000000001',
        seatJoinedAt: '2026-10-06T21:00:00.654321+00:00',
        classification: 'horse',
        status: 'canonical_boolean',
      },
      {
        userId: human,
        seat: 1,
        seatId: '30000000-0000-4000-8000-000000000002',
        seatJoinedAt: '2026-10-06T21:30:00+00:00',
        classification: 'human',
        status: 'canonical_boolean',
      },
    ],
  });
  const field = (handNumber: number, change: Record<string, unknown> = {}) => ({
    version: 1,
    status: 'captured',
    reasons: [],
    payloadDigest: PAYLOAD_HASH,
    producerVersion: 'accepted_hand_roster_v1',
    roster: capsule(handNumber),
    ...change,
  });
  async function commitWith(acceptedRoster: unknown, handNumber: number, extra = {}) {
    const input = obligationsParams(handNumber);
    const receipt = {
      success: true,
      atomic_hand_commit: true,
      history_id: historyId,
      replay: false,
      post_commit_obligations: true,
      post_commit_payload_hash: PAYLOAD_HASH,
      ...extra,
      ...(acceptedRoster === undefined ? {} : { accepted_roster: acceptedRoster }),
    };
    atomicRpcResults = [{ data: receipt, error: null }];
    const result = await logHandHistory(input);
    return { input, result, receipt };
  }
  const expectUnchangedSettlement = (
    result: Awaited<ReturnType<typeof logHandHistory>>,
    receipt: Record<string, unknown>
  ) => {
    expect(result).toEqual({
      handId: historyId,
      settlementCommitted: true,
      stackResult: {
        ...receipt,
        submission_id: historyId,
        submission_hash: 'b'.repeat(64),
        snapshot_completed: true,
      },
    });
    expect(rpcCalls).toHaveLength(1);
    expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
  };

  it('attaches a captured capsule as the private transport readReturnedRosterTransport accepts', async () => {
    const { readReturnedRosterTransport, digest } =
      await import('../horseAcceptedRoster/schema.js');
    const n = GLOBAL_HAND + 950;
    const { result, receipt } = await commitWith(field(n), n);
    expectUnchangedSettlement(result, receipt);
    const observed = mockObserveCompletedHand.mock.calls[0]![0] as CompletedHandObservation;
    const transport = observed.acceptedActorRoster!;
    expect(readReturnedRosterTransport(transport)).toEqual(transport);
    expect(transport.payloadDigest).toBe(PAYLOAD_HASH);
    expect(transport.rosterDigest).toBe(digest(capsule(n)));
    // A silent horse is in the census although it has no action in the hand.
    expect(transport.roster.actors.map((a) => [a.userId, a.classification])).toEqual([
      [horse, 'horse'],
      [human, 'human'],
    ]);
    expect(mockReportError).not.toHaveBeenCalled();
    // The settlement request itself never carries a roster.
    expect(JSON.stringify(retentionCalls)).not.toContain('accepted_actor_roster');
  });

  it.each([
    [
      'unavailable',
      field(1, { status: 'unavailable', roster: null, reasons: ['seat_identity_unavailable'] }),
    ],
    [
      'legacy_missing',
      field(1, { status: 'legacy_missing', roster: null, payloadDigest: PAYLOAD_HASH }),
    ],
    ['absent (older door)', undefined],
  ])('observes without a roster and without a report when the door says %s', async (_n, value) => {
    const n = GLOBAL_HAND + 951;
    const { result, receipt } = await commitWith(value, n);
    expectUnchangedSettlement(result, receipt);
    expect(mockObserveCompletedHand.mock.calls[0]![0]).not.toHaveProperty('acceptedActorRoster');
    expect(mockReportError).not.toHaveBeenCalled();
  });

  const throwing = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('SYNTHETIC_PRIVATE unreadable');
      },
    }
  );
  it.each([
    [
      'another hand number',
      (n: number) => field(n, { roster: capsule(n + 1) }),
      'accepted_roster_binding_mismatch',
    ],
    [
      'another history id',
      (n: number) => field(n, { roster: { ...capsule(n), handId: horse } }),
      'accepted_roster_binding_mismatch',
    ],
    [
      'a payload digest the receipt does not carry',
      (n: number) => field(n, { payloadDigest: 'f'.repeat(64) }),
      'accepted_roster_payload_digest_mismatch',
    ],
    [
      'an unsorted actor census',
      (n: number) => field(n, { roster: { ...capsule(n), actors: capsule(n).actors.reverse() } }),
      'accepted_roster_capsule_invalid',
    ],
    [
      'a caller-style is_horse field',
      (n: number) => field(n, { is_horse: true }),
      'accepted_roster_shape_invalid',
    ],
    [
      'a roster beside unavailable',
      (n: number) => field(n, { status: 'unavailable' }),
      'accepted_roster_unexpected_roster',
    ],
    [
      'an unknown producer',
      (n: number) => field(n, { producerVersion: 'caller' }),
      'accepted_roster_producer_invalid',
    ],
    ['an unreadable value', () => throwing, 'accepted_roster_unreadable'],
  ])('reports and observes without a roster for %s', async (_n, build, reason) => {
    const n = GLOBAL_HAND + 952;
    const { result, receipt } = await commitWith(build(n), n);
    expectUnchangedSettlement(result, receipt);
    expect(mockObserveCompletedHand.mock.calls[0]![0]).not.toHaveProperty('acceptedActorRoster');
    expect(mockReportError).toHaveBeenCalledWith(
      new Error(reason),
      'HandHistory.accepted_roster_unusable',
      { tableId: TABLE, handNumber: n }
    );
    expect(JSON.stringify(mockReportError.mock.calls)).not.toContain(horse);
  });

  it('never reads a roster off a refused or rolled-back receipt', async () => {
    atomicRpcResults = [
      {
        data: { success: false, reason: 'payload_mismatch', accepted_roster: field(1) },
        error: null,
      },
    ];
    await expect(logHandHistory(obligationsParams(GLOBAL_HAND + 953))).rejects.toThrow(
      /payload_mismatch/
    );
    expect(mockObserveCompletedHand).not.toHaveBeenCalled();
  });
});

/**
 * A LEDGER-INVARIANT REFUSAL IS DETERMINISTIC (2026-10-02).
 *
 * fn_ca_balance_has_its_ledger_row refuses the whole transaction at COMMIT
 * (23514 REFUSED: ...), records the refusal outside its rollback and raises a
 * critical incident (migration 20261002135708). The engine used to read the
 * PostgREST error as a lost response: thirteen identical replays over about
 * forty seconds, then a terminal generation whose successor replayed the
 * retained hand into the same refusal and was rebuilt every five seconds.
 */
describe('a ledger-invariant refusal of a hand', () => {
  const ledgerRefusal = {
    code: '23514',
    message:
      'REFUSED: balance_moved_without_its_ledger_row account=table_stack balance_delta=48.00 ledger_net=0.00',
  };
  const suspenseRefusal = {
    code: '23514',
    message:
      'REFUSED: balance_moved_against_settlement_suspense suspense_legs=10.00 moved=player_wallet:u:c 10.00',
  };

  it('is recognised by SQLSTATE and name, and nothing else is', () => {
    expect(isLedgerInvariantRefusal(ledgerRefusal)).toBe(true);
    expect(isLedgerInvariantRefusal(suspenseRefusal)).toBe(true);
    expect(isLedgerInvariantRefusal({ ...ledgerRefusal, code: 'P0001' })).toBe(false);
    expect(
      isLedgerInvariantRefusal({ code: '23514', message: 'tournament_full: 3 of 3 entrants' })
    ).toBe(false);
    expect(isLedgerInvariantRefusal({ message: 'response body timed out after commit' })).toBe(
      false
    );
    expect(isLedgerInvariantRefusal(null)).toBe(false);
  });

  it.each([
    ['the direct accepted-hand door', () => atomicParams(GLOBAL_HAND + 900)],
    ['the retained-submission door', () => obligationsParams(GLOBAL_HAND + 901)],
  ])(
    'through %s is refused once, by name, and never replayed or swallowed',
    async (_door, make) => {
      vi.useFakeTimers();
      try {
        atomicRpcResults = Array.from({ length: HAND_COMMIT_RETRY_DELAYS_MS.length + 1 }, () => ({
          data: null,
          error: ledgerRefusal,
        }));
        const pending = logHandHistory(make() as any);
        const outcome = pending.then(
          () => null,
          (e: unknown) => e
        );
        await vi.advanceTimersByTimeAsync(0);
        const error = (await outcome) as Error;
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe(
          `atomic hand commit refused (ledger_invariant): ${ledgerRefusal.message}`
        );
        // the semantic classifier the settlement path reads
        expect(/atomic hand commit refused/.test(error.message)).toBe(true);
        expect(
          rpcCalls.filter(
            (c) =>
              c.fn === 'fn_ca_commit_hand_settlement' || c.fn === 'fn_ca_commit_hand_submission'
          )
        ).toHaveLength(1);
        expect(mockWakeHandProjection).not.toHaveBeenCalled();
        expect(mockObserveCompletedHand).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('a lost response is still replayed (the refusal rule is not a blanket no-retry)', async () => {
    vi.useFakeTimers();
    try {
      atomicRpcResults = [
        { data: null, error: { message: 'response body timed out after commit' } },
        {
          data: { success: true, atomic_hand_commit: true, history_id: historyId },
          error: null,
        },
      ];
      const pending = logHandHistory(atomicParams(GLOBAL_HAND + 902) as any);
      await vi.advanceTimersByTimeAsync(250);
      await expect(pending).resolves.toMatchObject({ settlementCommitted: true });
      expect(rpcCalls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a restarted engine whose retained hand is refused holds the table instead of rebuilding it', async () => {
    resumeReply = { data: null, error: suspenseRefusal };
    const error = await resumeRetainedHandSubmission('t-1', 'i', 'g').catch((e) => e);
    expect(error).toBeInstanceOf(RetainedHandSubmissionRefusedError);
    expect(error).toMatchObject({ tableId: 't-1', code: LEDGER_INVARIANT_REFUSED });
    expect(error.message).toBe(
      `retained_hand_submission_readback_failed: ${LEDGER_INVARIANT_REFUSED}`
    );

    resumeReply = {
      data: null,
      error: { code: '57014', message: 'canceling statement due to statement timeout' },
    };
    const transient = await resumeRetainedHandSubmission('t-1', 'i', 'g').catch((e) => e);
    expect(transient).not.toBeInstanceOf(RetainedHandSubmissionRefusedError);
  });
});

/**
 * A FINISHED HAND OUTLIVES ITS DEALER'S PROOF (2026-10-04).
 *
 * 2026-10-03 23:43 a ~36 s database stall lapsed every cash proof while 85
 * finished hands were in settlement. The 30 retained before the stall were
 * settled by their successor; the 55 that were not were refused here before
 * retention and disposed. A lapsed cash generation now retains the exact
 * original under its own generation and only then refuses; the database
 * (migration 20261004201926) decides whether that generation may still retain.
 */
describe('a lapsed cash proof retains its finished hand before refusing', () => {
  const lapsedParams = (handNumber: number, retainWhenLeaseLapses = true) => {
    const input = obligationsParams(handNumber);
    const assertLeaseAuthority = vi.fn(() => {
      throw new Error('atomic hand commit refused (lease_proof_expired)');
    });
    return {
      ...input,
      atomicCommit: { ...input.atomicCommit, assertLeaseAuthority, retainWhenLeaseLapses },
      assertLeaseAuthority,
    };
  };

  it('retains the exact original, then refuses, and never commits', async () => {
    const lapsed = lapsedParams(GLOBAL_HAND + 700);
    await expect(logHandHistory(lapsed)).rejects.toThrow(
      /atomic hand commit refused \(lease_proof_expired\); original retained for the successor/
    );
    expect(retentionCalls).toHaveLength(1);
    expect(rpcCalls).toHaveLength(0);
    expect(mockWakeHandProjection).not.toHaveBeenCalled();
    expect(mockObserveCompletedHand).not.toHaveBeenCalled();

    // The retained request is byte-identical to the one a live proof retains.
    const live = obligationsParams(GLOBAL_HAND + 700);
    acceptAtomicHand();
    atomicRpcResults[0].data = {
      ...(atomicRpcResults[0].data as object),
      post_commit_obligations: true,
    };
    await logHandHistory(live);
    expect(retentionCalls).toHaveLength(2);
    // Same request apart from the wall-clock stamps of two separate calls.
    const unstamped = (request: Record<string, unknown>) => {
      const {
        started_at: _s,
        ended_at: _e,
        ...row
      } = request.p_hand_row as Record<string, unknown>;
      return { ...request, p_hand_row: row };
    };
    expect(unstamped(retentionCalls[0])).toEqual(unstamped(retentionCalls[1]));
    expect(retentionCalls[0]).toMatchObject({
      p_instance_id: 'engine-instance-1',
      p_lease_generation: leaseGeneration,
      p_hand_row: { id: historyId },
    });
  });

  it('is cash only: without the flag a lapsed proof refuses before any request', async () => {
    await expect(logHandHistory(lapsedParams(GLOBAL_HAND + 701, false))).rejects.toThrow(
      /^atomic hand commit refused \(lease_proof_expired\)$/
    );
    expect(retentionCalls).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
  });

  it('names a refusal by the door and stops asking', async () => {
    retentionReplies = [
      { data: null, error: { code: '55000', message: 'HAND_SUBMISSION_LEASE_UNPROVEN' } },
    ];
    await expect(logHandHistory(lapsedParams(GLOBAL_HAND + 702))).rejects.toThrow(
      /\(lease_proof_expired\); retention refused: HAND_SUBMISSION_LEASE_UNPROVEN$/
    );
    expect(retentionCalls).toHaveLength(1);
    expect(rpcCalls).toHaveLength(0);
  });

  it('asks again after an unanswered retention, within the commit budget', async () => {
    vi.useFakeTimers();
    try {
      retentionReplies = [
        new Error('supabase_timeout'),
        { data: null, error: { message: 'upstream connect error' } },
      ];
      const pending = logHandHistory(lapsedParams(GLOBAL_HAND + 703)).catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(
        HAND_COMMIT_RETRY_DELAYS_MS[0] + HAND_COMMIT_RETRY_DELAYS_MS[1]
      );
      const refusal = await pending;
      expect(String(refusal)).toMatch(/original retained for the successor/);
      expect(retentionCalls).toHaveLength(3);
      expect(retentionCalls[2]).toEqual(retentionCalls[0]);
      expect(rpcCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when every retention attempt went unanswered', async () => {
    vi.useFakeTimers();
    try {
      retentionReplies = Array.from(
        { length: HAND_COMMIT_RETRY_DELAYS_MS.length + 1 },
        () => new Error('supabase_timeout')
      );
      const pending = logHandHistory(lapsedParams(GLOBAL_HAND + 704)).catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(
        HAND_COMMIT_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
      );
      expect(String(await pending)).toMatch(
        /\(lease_proof_expired\); retention unknown: supabase_timeout$/
      );
      expect(retentionCalls).toHaveLength(HAND_COMMIT_RETRY_DELAYS_MS.length + 1);
      expect(rpcCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retain twice when the proof lapses after a live retention', async () => {
    vi.useFakeTimers();
    try {
      const input = obligationsParams(GLOBAL_HAND + 705);
      let live = true;
      const assertLeaseAuthority = vi.fn(() => {
        if (!live) throw new Error('atomic hand commit refused (lease_proof_expired)');
      });
      atomicRpcResults = [{ data: null, error: { message: 'supabase_timeout' } }];
      const pending = logHandHistory({
        ...input,
        atomicCommit: { ...input.atomicCommit, assertLeaseAuthority, retainWhenLeaseLapses: true },
      }).catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(0);
      live = false;
      await vi.advanceTimersByTimeAsync(HAND_COMMIT_RETRY_DELAYS_MS[0]);
      expect(String(await pending)).toMatch(
        /^Error: atomic hand commit refused \(lease_proof_expired\)$/
      );
      expect(retentionCalls).toHaveLength(1);
      expect(rpcCalls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('retained original accepted terminal transport', () => {
  it('captures before settlement and recovery journals that exact original without a financial replay', async () => {
    vi.stubEnv('GIT_COMMIT_SHA', 'a'.repeat(40));
    try {
      const input = obligationsParams();
      const clockAction = {
        ...input.actions[1]!,
        timestamp: 1000,
        origin: 'horse_policy' as const,
      };
      input.actions = input.actions.map((action, index) => (index === 1 ? clockAction : action));
      retainHorseTurnClock(clockAction, 100, 2000, 'strategy');
      const rawRoster = {
        version: 1,
        status: 'captured',
        reasons: [],
        payloadDigest: 'c'.repeat(64),
        producerVersion: 'accepted_hand_roster_v1',
        roster: doorRosterCapsule(input.tableId, input.handNumber, historyId),
      };
      atomicRpcResults = [
        {
          data: {
            success: true,
            atomic_hand_commit: true,
            history_id: historyId,
            post_commit_completed: true,
            post_commit_obligations: true,
            post_commit_payload_hash: 'c'.repeat(64),
            accepted_roster: rawRoster,
          },
          error: null,
        },
      ];
      const observedHands = [
        {
          table_id: input.tableId,
          hand_number: input.handNumber,
          viewer_id: '11111111-1111-4111-8111-111111111111',
        },
      ];
      await logHandHistory({ ...input, observedHands });
      const ordinaryRoster = mockObserveCompletedHand.mock.calls[0]![0].acceptedActorRoster;
      expect(ordinaryRoster).toBeDefined();
      const retained = retentionCalls[0] as any;
      expect(retained.p_hand_row._observed_hands).toEqual(observedHands);
      const packet = retained.p_hand_row._accepted_post_commit_facts.horse_accepted_terminal;
      expect(packet.sourceRelease).toBe('a'.repeat(40));
      expect(packet.originalLease).toBe(leaseGeneration);
      expect(packet.observation.horseTurnClocks).toEqual([
        {
          actionIndex: 1,
          startedAtMs: 100,
          deadlineMs: 2000,
          acceptedAtMs: 1000,
          path: 'strategy',
        },
      ]);
      expect(packet.observation.horseTurnClocks).toEqual(
        mockObserveCompletedHand.mock.calls[0]![0].horseTurnClocks
      );
      // Changing the live private sidecar after acceptance cannot rewrite recovery.
      retainHorseTurnClock(clockAction, 200, 3000, 'strategy');

      expect(packet.observation.actions).toEqual(
        mockObserveCompletedHand.mock.calls[0]![0].actions
      );
      const receipt = {
        found: true,
        completed: true,
        success: true,
        atomic_hand_commit: true,
        snapshot_completed: true,
        post_commit_completed: true,
        table_id: input.tableId,
        history_id: historyId,
        submission_id: historyId,
        submission_hash: 'b'.repeat(64),
        hand_number: String(input.handNumber),
        post_commit_payload_hash: 'c'.repeat(64),
        accepted_roster: rawRoster,
      };
      resumeReply = { data: receipt, error: null };
      terminalRead = {
        data: {
          hand_id: historyId,
          table_id: input.tableId,
          hand_number: input.handNumber,
          post_commit_completed_at: '2026-11-10T00:00:00Z',
          post_commit_payload_hash: 'c'.repeat(64),
          post_commit_payload: { accepted_hand_facts: { horse_accepted_terminal: packet } },
        },
        error: null,
      };
      const writes = rpcCalls.length;
      mockObserveCompletedHand.mockClear();
      await resumeRetainedHandSubmission(input.tableId, 'successor', 'successor-lease');
      expect(rpcCalls).toHaveLength(writes);
      expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
      expect(mockObserveCompletedHand.mock.calls[0]![0]).toMatchObject({
        ...packet.observation,
        acceptedActorRoster: ordinaryRoster,
        terminalOnlySourceRelease: 'a'.repeat(40),
      });
      for (const unusable of [
        undefined,
        { ...rawRoster, payloadDigest: 'd'.repeat(64) },
        { ...rawRoster, status: 'legacy_missing', roster: null },
      ]) {
        resumeReply = { data: { ...receipt, accepted_roster: unusable }, error: null };
        await resumeRetainedHandSubmission(input.tableId, 'successor', 'successor-lease');
        expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
      }
      resumeReply = { data: receipt, error: null };
      terminalRead.data.post_commit_payload_hash = 'd'.repeat(64);
      await resumeRetainedHandSubmission(input.tableId, 'successor', 'successor-lease');
      expect(mockObserveCompletedHand).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

/**
 * HVH2D-EXE-002 (2026-11-12): the omission of public_memory_domain is counted
 * at the storage boundary, once per accepted hand, and changes nothing written.
 */
describe('logHandHistory - a hand logged without its public memory domain is counted', () => {
  const showdownReveal = [
    { user_id: 'u1', seat: 1, reveal_order: 1, mucked: false, hand_name: 'Pair' },
    { user_id: 'u2', seat: 2, reveal_order: 2, mucked: true },
  ];
  const validDomain = { version: 1 as const, speed: 'table' as const, ante: 'none' as const };
  const loggedNow = (labels: Record<string, string>) => handMemoryDomainLoggedTotal.get(labels);
  const missingNow = () =>
    Object.fromEntries(
      handMemoryDomainMissingTotal
        .snapshot()
        .filter((s) => s.value > 0)
        .map((s) => [`${s.labels.mode}|${s.labels.reached_showdown}|${s.labels.reason}`, s.value])
    );
  const missingDelta = (before: Record<string, number>) => {
    const after = missingNow();
    return Object.fromEntries(
      Object.entries(after)
        .map(([k, v]) => [k, v - (before[k] ?? 0)] as const)
        .filter(([, v]) => v !== 0)
    );
  };
  const cashShowdownSupported = {
    mode: 'cash',
    reached_showdown: 'true',
    learner_scope: 'supported',
  };

  it('a valid domain counts the hand and no omission', async () => {
    const logged = loggedNow(cashShowdownSupported);
    const missing = missingNow();
    acceptAtomicHand();
    await logHandHistory({ ...identityParams(), showdownReveal, publicMemoryDomain: validDomain });
    const row = rpcCalls[0].args.p_hand_row as Record<string, unknown>;
    expect(row.public_memory_domain).toEqual(validDomain);
    expect(loggedNow(cashShowdownSupported) - logged).toBe(1);
    expect(missingDelta(missing)).toEqual({});
  });

  it.each([
    ['null', null],
    ['not supplied', undefined],
  ])('a %s domain on a cash showdown hand is one absent omission', async (_name, domain) => {
    const logged = loggedNow(cashShowdownSupported);
    const missing = missingNow();
    acceptAtomicHand();
    await logHandHistory({ ...identityParams(), showdownReveal, publicMemoryDomain: domain });
    expect(rpcCalls[0].args.p_hand_row).not.toHaveProperty('public_memory_domain');
    expect(loggedNow(cashShowdownSupported) - logged).toBe(1);
    expect(missingDelta(missing)).toEqual({ 'cash|true|absent': 1 });
  });

  it('a supplied domain that fails validity is invalid, not absent, and is still not written', async () => {
    const logged = loggedNow(cashShowdownSupported);
    const missing = missingNow();
    acceptAtomicHand();
    await logHandHistory({
      ...identityParams(),
      showdownReveal,
      publicMemoryDomain: { version: 1, speed: 'turbo', ante: 'none' } as any,
    });
    expect(rpcCalls[0].args.p_hand_row).not.toHaveProperty('public_memory_domain');
    expect(loggedNow(cashShowdownSupported) - logged).toBe(1);
    expect(missingDelta(missing)).toEqual({ 'cash|true|invalid': 1 });
  });

  it('labels a tournament hand without showdown by its own mode and street', async () => {
    const labels = { mode: 'tournament', reached_showdown: 'false', learner_scope: 'supported' };
    const logged = loggedNow(labels);
    const missing = missingNow();
    const tournamentId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    atomicRpcResults = [
      {
        data: {
          success: true,
          atomic_hand_commit: true,
          history_id: historyId,
          written: { u1: 118, u2: 80 },
          tournament_id: tournamentId,
          tournament_players_synced: true,
          tournament_player_count: 2,
          tournament_player_user_ids: ['u1', 'u2'],
          tournament_player_chips: [
            { user_id: 'u1', chips: 118 },
            { user_id: 'u2', chips: 80 },
          ],
        },
        error: null,
      },
    ];
    await logHandHistory({ ...identityParams(), tournamentId, publicMemoryDomain: null });
    expect(loggedNow(labels) - logged).toBe(1);
    expect(missingDelta(missing)).toEqual({ 'tournament|false|absent': 1 });
  });

  it('a tournament hand names the serving engine build too (aHandNamesTheEngineBuildThatDealtIt)', async () => {
    const sha = 'fe09'.repeat(10);
    const tournamentId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    try {
      vi.stubEnv('GIT_COMMIT_SHA', sha);
      rpcCalls.length = 0;
      atomicRpcResults = [
        {
          data: {
            success: true,
            atomic_hand_commit: true,
            history_id: historyId,
            written: { u1: 118, u2: 80 },
            tournament_id: tournamentId,
            tournament_players_synced: true,
            tournament_player_count: 2,
            tournament_player_user_ids: ['u1', 'u2'],
            tournament_player_chips: [
              { user_id: 'u1', chips: 118 },
              { user_id: 'u2', chips: 80 },
            ],
          },
          error: null,
        },
      ];
      await logHandHistory({ ...identityParams(), tournamentId, publicMemoryDomain: null });
      const commit = rpcCalls.find((c) => c.fn === 'fn_ca_commit_hand_settlement');
      expect(commit).toBeDefined();
      const row = commit!.args.p_hand_row as Record<string, unknown>;
      expect(row.tournament_id).toBe(tournamentId);
      expect(row.engine_build).toBe(sha);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a tournament hand at an anonymous table is stored anonymous too, user ids unchanged', async () => {
    const tournamentId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    rpcCalls.length = 0;
    atomicRpcResults = [
      {
        data: {
          success: true,
          atomic_hand_commit: true,
          history_id: historyId,
          written: { u1: 118, u2: 80 },
          tournament_id: tournamentId,
          tournament_players_synced: true,
          tournament_player_count: 2,
          tournament_player_user_ids: ['u1', 'u2'],
          tournament_player_chips: [
            { user_id: 'u1', chips: 118 },
            { user_id: 'u2', chips: 80 },
          ],
        },
        error: null,
      },
    ];
    const base = identityParams();
    await logHandHistory({
      ...base,
      tournamentId,
      publicMemoryDomain: null,
      anonymous: true,
      players: base.players.map((p, i) => ({ ...p, username: `Real${i}` })),
    });
    const commit = rpcCalls.find((c) => c.fn === 'fn_ca_commit_hand_settlement');
    expect(commit).toBeDefined();
    const row = commit!.args.p_hand_row as Record<string, unknown>;
    const stored = row.players as Array<Record<string, unknown>>;
    expect(stored.length).toBeGreaterThan(0);
    for (const [i, p] of stored.entries()) {
      expect(p.username).toBe(`Player ${base.players[i].seat}`);
      expect(p.userId).toBe(base.players[i].userId);
      expect(p.anonymous).toBe(true);
    }
    expect(JSON.stringify(row)).not.toContain('Real0');
  });

  it('a variant the exact-memory trigger never learns is exempt: unsupported_variant', async () => {
    const labels = { mode: 'cash', reached_showdown: 'true', learner_scope: 'unsupported_variant' };
    const logged = loggedNow(labels);
    const supported = loggedNow(cashShowdownSupported);
    const missing = missingNow();
    acceptAtomicHand();
    await logHandHistory({
      ...identityParams(),
      gameVariant: 'ofc',
      showdownReveal,
      publicMemoryDomain: null,
    });
    expect(loggedNow(labels) - logged).toBe(1);
    expect(loggedNow(cashShowdownSupported) - supported).toBe(0);
    expect(missingDelta(missing)).toEqual({ 'cash|true|unsupported_variant': 1 });
  });

  it('an identical-request retry inside the commit counts the hand once', async () => {
    vi.useFakeTimers();
    try {
      const logged = loggedNow(cashShowdownSupported);
      const missing = missingNow();
      atomicRpcResults = [
        { data: null, error: { message: 'upstream connect error' } },
        { data: { success: false, reason: 'in_flight' }, error: null },
        { data: { success: true, atomic_hand_commit: true, history_id: historyId }, error: null },
      ];
      const pending = logHandHistory({
        ...identityParams(),
        showdownReveal,
        publicMemoryDomain: null,
      });
      await vi.advanceTimersByTimeAsync(
        HAND_COMMIT_RETRY_DELAYS_MS[0] + HAND_COMMIT_RETRY_DELAYS_MS[1]
      );
      await pending;
      expect(rpcCalls.filter((c) => c.fn === 'fn_ca_commit_hand_settlement')).toHaveLength(3);
      expect(loggedNow(cashShowdownSupported) - logged).toBe(1);
      expect(missingDelta(missing)).toEqual({ 'cash|true|absent': 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a hand the commit refused is not counted at all', async () => {
    const logged = handMemoryDomainLoggedTotal.snapshot().reduce((sum, s) => sum + s.value, 0);
    const missing = missingNow();
    atomicRpcResults = [{ data: { success: false, reason: 'stale_hand' }, error: null }];
    await expect(
      logHandHistory({ ...identityParams(), showdownReveal, publicMemoryDomain: null })
    ).rejects.toThrow('atomic hand commit refused');
    expect(handMemoryDomainLoggedTotal.snapshot().reduce((sum, s) => sum + s.value, 0)).toBe(
      logged
    );
    expect(missingDelta(missing)).toEqual({});
  });
});

/**
 * HVH2D-EXE-002 coverage (2026-11-12, the verifier's follow-up to #10640): a
 * retained hand a replacement engine commits never reaches logHandHistory's
 * count, and the exact-memory trigger fires on it all the same.
 */
describe('resumeRetainedHandSubmission - a retained hand this call committed is counted once', () => {
  const TABLE = '11111111-1111-1111-1111-111111111111';
  const showdown = [{ user_id: 'u1', seat: 1, reveal_order: 1, mucked: false, hand_name: 'Pair' }];
  const receipt = (financialHandoff: boolean | undefined) => ({
    found: true,
    completed: true,
    success: true,
    atomic_hand_commit: true,
    snapshot_completed: true,
    post_commit_completed: true,
    table_id: TABLE,
    history_id: historyId,
    submission_id: historyId,
    submission_hash: 'b'.repeat(64),
    hand_number: '4242',
    ...(financialHandoff === undefined ? {} : { financial_handoff: financialHandoff }),
  });
  const total = (counter: typeof handMemoryDomainLoggedTotal) =>
    counter.snapshot().reduce((sum, s) => sum + s.value, 0);
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  };
  const resume = async () => {
    const out = await resumeRetainedHandSubmission(TABLE, 'successor', 'successor-lease');
    await settle();
    return out;
  };

  it('counts the stored row of the hand it handed off, and not the replays that follow', async () => {
    const labels = { mode: 'cash', reached_showdown: 'true' };
    const logged = handMemoryDomainLoggedTotal.get({ ...labels, learner_scope: 'supported' });
    const absent = handMemoryDomainMissingTotal.get({ ...labels, reason: 'absent' });
    const loggedAll = total(handMemoryDomainLoggedTotal);
    const missingAll = total(handMemoryDomainMissingTotal);
    terminalRead = { data: null, error: null };
    storedHandRead = {
      data: { public_memory_domain: null, game_variant: 'nlh', tournament_id: null, showdown },
      error: null,
    };
    resumeReply = { data: receipt(true), error: null };
    expect(await resume()).toEqual({ handNumber: 4242, submissionId: historyId });
    expect(calls.map((c) => c.table)).toContain('hand_history');
    expect(
      handMemoryDomainLoggedTotal.get({ ...labels, learner_scope: 'supported' }) - logged
    ).toBe(1);
    expect(handMemoryDomainMissingTotal.get({ ...labels, reason: 'absent' }) - absent).toBe(1);

    // The same hand, read again by a later start: already committed, so the
    // door answers financial_handoff false (or, from an older door, nothing).
    calls.length = 0;
    for (const replay of [false, undefined]) {
      resumeReply = { data: receipt(replay), error: null };
      await resume();
    }
    expect(calls.map((c) => c.table)).not.toContain('hand_history');
    expect(total(handMemoryDomainLoggedTotal) - loggedAll).toBe(1);
    expect(total(handMemoryDomainMissingTotal) - missingAll).toBe(1);
  });

  it('files a handed-off tournament hand with its valid domain under tournament, with no omission', async () => {
    const labels = { mode: 'tournament', reached_showdown: 'false', learner_scope: 'supported' };
    const logged = handMemoryDomainLoggedTotal.get(labels);
    const missingAll = total(handMemoryDomainMissingTotal);
    terminalRead = { data: null, error: null };
    storedHandRead = {
      data: {
        public_memory_domain: { version: 1, speed: 'table', ante: 'big_blind' },
        game_variant: 'nlh',
        tournament_id: '22222222-2222-4222-8222-222222222222',
        showdown: null,
      },
      error: null,
    };
    resumeReply = { data: receipt(true), error: null };
    await resume();
    expect(handMemoryDomainLoggedTotal.get(labels) - logged).toBe(1);
    expect(total(handMemoryDomainMissingTotal)).toBe(missingAll);
  });

  it.each([
    ['answers an error', { data: null, error: { message: 'statement timeout' } }],
    ['finds no row', { data: null, error: null }],
    ['throws', new Error('fetch failed')],
  ] as const)(
    'a read-back that %s counts nothing and changes nothing about the admission',
    async (_name, read) => {
      const loggedAll = total(handMemoryDomainLoggedTotal);
      const missingAll = total(handMemoryDomainMissingTotal);
      terminalRead = { data: null, error: null };
      storedHandRead = read as typeof storedHandRead;
      resumeReply = { data: receipt(true), error: null };
      expect(await resume()).toEqual({ handNumber: 4242, submissionId: historyId });
      expect(total(handMemoryDomainLoggedTotal)).toBe(loggedAll);
      expect(total(handMemoryDomainMissingTotal)).toBe(missingAll);
    }
  );
});
