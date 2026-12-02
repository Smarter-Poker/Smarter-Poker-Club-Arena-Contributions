import { HorseHistoryRetentionBudget, HISTORY_PACKET_MAX_BYTES } from './ownPublicHistoryBudget.js';
import { drainFires, enableBrainTelemetry } from '../BrainTelemetry.js';
import { expect, it, vi } from 'vitest';
import {
  HorseOwnPublicHistoryCache,
  makeOwnPublicHistoryPacket,
  ownPublicHistoryIsValid,
} from './ownPublicHistory.js';
import {
  decisionRequest,
  heroId,
  opponentId,
  tableId,
  requestAt,
  lease,
} from '../../testing/horseRegression/plan/fixture.js';
import { HorseObserverReads } from './observerReads.js';
import { HorseMind } from '../HorseMind.js';
import { horsePlanHandKey } from '../HorseDecisionEffects.js';
import { horsePlanContextFromDecision } from '../HorsePlanHandIdentity.js';
import { horseObserverReadContextFromRequest } from '../HorseObserverReadContext.js';
import type { ObserveCompletedHandRequest } from './protocol.js';
import { horseJournalJson } from '../../services/horseDecisionJournal/record.js';

const context = () => horseObserverReadContextFromRequest(decisionRequest())!;
const window = () => ({
  version: 1 as const,
  source: 'original_dealt_public_v1' as const,
  context: context(),
  capped: false,
  hands: [
    {
      handId: '55555555-5555-4555-8555-555555555555',
      tableId,
      handNumber: 1000001,
      observerId: heroId,
      observerSeat: 1,
      position: 'BTN',
      playersDealt: 2,
      variant: 'nlh',
      format: 'cash',
      playedAtMs: 100,
      bigBlind: 2,
      actions: [
        {
          seat: 1,
          userId: heroId,
          action: 'raise',
          amount: 6,
          stage: 'preflop',
          timestamp: 10,
          isFullRaise: true,
        },
        { seat: 2, userId: opponentId, action: 'fold', amount: 0, stage: 'preflop', timestamp: 20 },
      ],
      results: [
        { user_id: heroId, net: 2 },
        { user_id: opponentId, net: -2 },
      ],
    },
  ],
});
it('makes an explicit bounded public window, with no cards or pooled profile fields', () => {
  const packet = makeOwnPublicHistoryPacket(window(), 200)!;
  expect(ownPublicHistoryIsValid(packet, context(), 200)).toBe(true);
  expect(packet.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(packet)).not.toMatch(/cards|showdown|hole_cards|donor|counters/);
});
it('retains its digest through the actual journal key ordering without accepting changed content', () => {
  const packet = makeOwnPublicHistoryPacket(window(), 200)!;
  const retained = JSON.parse(horseJournalJson(packet));
  expect(ownPublicHistoryIsValid(retained, context(), 200)).toBe(true);
  retained.hands[0].actions[0].amount++;
  expect(ownPublicHistoryIsValid(retained, context(), 200)).toBe(false);
});
it.each([
  'observer',
  'variant',
  'format',
  'count',
  'unknown_position',
  'nonparticipant',
  'cards',
  'future_hand',
  'duplicate',
  'oversized',
])('refuses a %s history instead of repairing or pooling it', (fault) => {
  const source: any = window();
  if (fault === 'observer') source.context = { ...source.context, observerId: opponentId };
  if (fault === 'variant') source.hands[0].variant = 'plo5';
  if (fault === 'format') source.hands[0].format = 'mtt';
  if (fault === 'count') source.hands[0].playersDealt = 6;
  if (fault === 'unknown_position') source.hands[0].position = 'UNKNOWN';
  if (fault === 'nonparticipant') source.hands[0].observerId = opponentId;
  if (fault === 'cards') source.hands[0].actions[0].cards = ['Ah', 'Kh'];
  if (fault === 'future_hand') source.hands[0].playedAtMs = 201;
  if (fault === 'duplicate') source.hands.push(structuredClone(source.hands[0]));
  if (fault === 'oversized') source.hands = Array.from({ length: 65 }, () => source.hands[0]);
  expect(makeOwnPublicHistoryPacket(source, 200)).toBeNull();
});
it('binds the context, exact available time and bytes and refuses a later public response for an older snapshot', () => {
  const packet = makeOwnPublicHistoryPacket(window(), 200)!;
  expect(ownPublicHistoryIsValid(packet, context(), 199)).toBe(false);
  expect(ownPublicHistoryIsValid(packet, { ...context(), observerId: opponentId }, 201)).toBe(
    false
  );
  const changed = structuredClone(packet);
  changed.hands[0].actions[0].amount++;
  expect(ownPublicHistoryIsValid(changed, context(), 201)).toBe(false);
});
it('loads only on the actual request, shares no contexts, never waits on the turn, and labels availability after response', async () => {
  let resolve!: (v: unknown) => void;
  const load = vi.fn(
    () =>
      new Promise<unknown>((r) => {
        resolve = r;
      })
  );
  let now = 100;
  const cache = new HorseOwnPublicHistoryCache(load, () => now);
  expect(cache.forSnapshot(context(), 100)).toBeUndefined();
  expect(cache.forSnapshot(context(), 101)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(1);
  now = 200;
  resolve(window());
  await Promise.resolve();
  await Promise.resolve();
  expect(cache.forSnapshot(context(), 199)).toBeUndefined();
  const packet = cache.forSnapshot(context(), 200)!;
  expect(packet.availableAtMs).toBe(200);
  cache.acknowledge(context(), packet.digest);
  expect(cache.forSnapshot(context(), 201)).toBeUndefined();
  cache.acknowledge(context(), null); // an evicted/restarted worker needs the original window again
  expect(cache.forSnapshot(context(), 202)?.digest).toBe(packet.digest);
  expect(cache.forSnapshot({ ...context(), observerId: opponentId }, 202)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(2);
});
it('keeps failed or unavailable history explicit and does not start a retry timer or another request', async () => {
  const load = vi.fn(async () => {
    throw Error('unavailable');
  });
  const cache = new HorseOwnPublicHistoryCache(load, () => 200);
  expect(cache.forSnapshot(context(), 200)).toBeUndefined();
  await Promise.resolve();
  await Promise.resolve();
  expect(cache.forSnapshot(context(), 300)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(1);
});
it.each(['synchronous', 'rejected', 'response_processing'] as const)(
  'settles a %s failure without an unhandled rejection or exhausted request capacity',
  async (failure) => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const load = vi.fn(() => {
        if (failure === 'synchronous') throw Error('synchronous provider failure');
        return failure === 'rejected'
          ? Promise.reject(Error('provider rejection'))
          : Promise.resolve(window());
      });
      const cache = new HorseOwnPublicHistoryCache(load, () => {
        if (failure === 'response_processing') throw Error('response processing failed');
        return 200;
      });
      expect(cache.forSnapshot(context(), 200)).toBeUndefined();
      // Drain this actual request's promise chain, without a timer or retry.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(cache.state(context())).toBe('unavailable');
      expect(cache.forSnapshot(context(), 300)).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(1);
    }
    const next = new HorseOwnPublicHistoryCache(
      async () => window(),
      () => 200
    );
    expect(next.forSnapshot(context(), 200)).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(next.state(context())).toBe('available');
    expect(next.forSnapshot(context(), 201)).toMatchObject({ availableAtMs: 200 });
  }
);
it('preserves the original accepted plan while historical observations are installed', () => {
  const bank = new HorseObserverReads(2048, 4096, () => 50);
  const request = decisionRequest();
  request.ownPublicHistoryState = 'pending';
  const key = horsePlanHandKey(
    request.gameState.actionHistory,
    horsePlanContextFromDecision(request)
  )!;
  bank.run(request, () => {});
  bank.runIssued(request, () => HorseMind.notePlan(key, heroId, true));
  const next = {
    ...request,
    requestId: request.requestId + 1,
    decisionTimeMs: request.decisionTimeMs + 1,
    ownPublicHistory: makeOwnPublicHistoryPacket(window(), 200)!,
  };
  bank.run(next, () => {
    expect(HorseMind.getPlan(key, heroId)).toBe(true);
    expect(HorseMind.getStats(opponentId)).toMatchObject({ hands: 1, folds: 1 });
  });
  expect(bank.receipt(next)).toMatchObject({ version: 2, history: 'own_public_window' });
  expect(HorseMind.getPlan(key, heroId)).toBeUndefined();
  HorseMind.reset();
});
it('does not let a transport caller mutate the cached public window', async () => {
  const cache = new HorseOwnPublicHistoryCache(
    async () => window(),
    () => 200
  );
  cache.forSnapshot(context(), 200);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  const returned = cache.forSnapshot(context(), 201)!;
  returned.hands[0].actions[0].amount = 999;
  expect(cache.forSnapshot(context(), 201)!.hands[0].actions[0].amount).toBe(6);
});

it('restores river-call evidence after restart only inside the original observer window, once per hand', () => {
  const source: any = window();
  source.hands = Array.from({ length: 12 }, (_, i) => ({
    ...structuredClone(window().hands[0]),
    handId: `55555555-5555-4555-8555-${String(i + 1).padStart(12, '0')}`,
    handNumber: 1000001 + i,
    playedAtMs: 100 + i,
    actions: [
      { seat: 1, userId: heroId, action: 'bet', amount: 10, stage: 'river', timestamp: 1 },
      { seat: 2, userId: opponentId, action: 'call', amount: 10, stage: 'river', timestamp: 2 },
    ],
    riverCalls: [{ userId: opponentId, weak: true }],
  }));
  const packet = makeOwnPublicHistoryPacket(source, 200)!;
  expect(packet).not.toBeNull();
  expect(JSON.stringify(packet)).not.toMatch(/cards|showdown|hand_name|pooled/);
  for (let restart = 0; restart < 2; restart++) {
    HorseMind.reset();
    const bank = new HorseObserverReads(2048, 4096, () => 50);
    const first = { ...decisionRequest(), ownPublicHistoryState: 'pending' as const };
    bank.run(first, () => undefined);
    const restored = { ...first, requestId: first.requestId + 1, ownPublicHistory: packet };
    for (let duplicate = 0; duplicate < 2; duplicate++)
      bank.run(restored, () => {
        expect(HorseMind.getScopedStats(opponentId, 'holdem:hu')).toMatchObject({
          riverCallSD: 12,
          riverCallSDWeak: 12,
        });
        HorseMind.setDecisionScope('holdem:hu', 'nlh');
        expect(HorseMind.riverCallLightTendency(opponentId, 0.4)).toBe(1);
      });
    expect(HorseMind.getStats(opponentId)).toBeUndefined();
  }
  HorseMind.reset();
});
it.each(
  (['missing', 'empty', 'present'] as const).flatMap((categories) =>
    (['pending', 'unavailable'] as const).map((historyState) => ({ categories, historyState }))
  )
)(
  'keeps live showdown evidence with $categories categories after $historyState history, without counting twice',
  ({ categories, historyState }) => {
    HorseMind.reset();
    const source: any = window();
    const hand = source.hands[0];
    hand.handNumber = 1000100;
    hand.actions = [
      { seat: 1, userId: heroId, action: 'bet', amount: 10, stage: 'river', timestamp: 1 },
      { seat: 2, userId: opponentId, action: 'call', amount: 10, stage: 'river', timestamp: 2 },
    ];
    if (categories !== 'missing')
      hand.riverCalls = categories === 'empty' ? [] : [{ userId: opponentId, weak: true }];
    const packet = makeOwnPublicHistoryPacket(source, 200)!;
    expect(packet).not.toBeNull();
    const bank = new HorseObserverReads(2048, 4096, () => 50);
    const first = { ...decisionRequest(), ownPublicHistoryState: historyState };
    bank.run(first, () => undefined);
    const live: ObserveCompletedHandRequest = {
      type: 'OBSERVE_COMPLETED_HAND',
      requestId: 101,
      generation: hand.handNumber,
      fence: `${tableId}:${hand.handNumber}:${first.fence.split(':')[3]}:observe`,
      handKey: `${tableId}:${hand.handNumber}`,
      committedHandId: hand.handId,
      bigBlind: hand.bigBlind,
      actions: hand.actions,
      results: hand.results,
      riverCallContext: { variant: 'nlh', boardCount: 1 },
      showdown: [{ user_id: opponentId, mucked: false, hand_name: 'Pair' }],
    };
    expect(bank.complete(live, () => undefined)).toBe(1);
    const restored = {
      ...first,
      requestId: first.requestId + 1,
      decisionTimeMs: first.decisionTimeMs + 1,
      ownPublicHistory: packet,
    };
    for (let duplicate = 0; duplicate < 2; duplicate++)
      bank.run(restored, () => {
        expect(HorseMind.getScopedStats(opponentId, 'holdem:hu')).toMatchObject({
          hands: 1,
          riverCallSD: 1,
          riverCallSDWeak: 1,
        });
      });
    expect(bank.complete(live, () => undefined)).toBe(0);
    expect(HorseMind.getStats(opponentId)).toBeUndefined();
    HorseMind.reset();
  }
);
it.each(['duplicate', 'other_actor', 'extra', 'wrong_type', 'not_called'])(
  'refuses malformed retained public river evidence: %s',
  (fault) => {
    const source: any = window();
    source.hands[0].actions[1] = {
      seat: 2,
      userId: opponentId,
      action: 'call',
      amount: 10,
      stage: 'river',
      timestamp: 2,
    };
    source.hands[0].riverCalls = [{ userId: opponentId, weak: true }];
    const sample = source.hands[0].riverCalls[0];
    if (fault === 'duplicate') source.hands[0].riverCalls.push({ ...sample });
    if (fault === 'other_actor') sample.userId = heroId;
    if (fault === 'extra') sample.cards = ['Ah'];
    if (fault === 'wrong_type') sample.weak = 'true';
    if (fault === 'not_called') source.hands[0].actions[1].action = 'fold';
    expect(makeOwnPublicHistoryPacket(source, 200)).toBeNull();
  }
);

it('recovers a failed context only on a later real request after cooldown, with coalescing and no timer', async () => {
  let now = 100;
  let resolve!: (v: unknown) => void;
  const load = vi
    .fn()
    .mockRejectedValueOnce(Error('temporary'))
    .mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        })
    );
  const cache = new HorseOwnPublicHistoryCache(load, () => now);
  cache.forSnapshot(context(), 100);
  await new Promise<void>((r) => setImmediate(r));
  expect(cache.state(context())).toBe('unavailable');
  now = 60_099;
  cache.forSnapshot(context(), now);
  expect(load).toHaveBeenCalledTimes(1);
  now = 60_100;
  cache.forSnapshot(context(), now);
  cache.forSnapshot(context(), now + 1);
  expect(load).toHaveBeenCalledTimes(2);
  expect(cache.state(context())).toBe('pending');
  resolve(window());
  await new Promise<void>((r) => setImmediate(r));
  expect(cache.forSnapshot(context(), now)).toMatchObject({ availableAtMs: now });
  expect(cache.forSnapshot({ ...context(), observerId: opponentId }, now)).toBeUndefined();
});

it('bounds a long failed-load tail and explicitly caps recovered evidence while preserving issued plans', () => {
  const bank = new HorseObserverReads(2048, 4096, () => 200);
  const source = window();
  for (let i = 0; i < 65; i++) {
    const handNumber = 1000200 + i;
    const r = {
      ...requestAt(i + 1, tableId, handNumber),
      ownPublicHistoryState: 'pending' as const,
    };
    bank.run(r, () => undefined);
    bank.complete(
      {
        type: 'OBSERVE_COMPLETED_HAND',
        requestId: 1000 + i,
        generation: handNumber,
        fence: `${tableId}:${handNumber}:${lease}:observe`,
        handKey: `${tableId}:${handNumber}`,
        committedHandId: `77777777-7777-4777-8777-${String(i + 1).padStart(12, '0')}`,
        bigBlind: 2,
        actions: source.hands[0].actions,
        showdown: null,
      },
      () => undefined
    );
  }
  const recovered = {
    ...requestAt(2000, tableId, 1000300),
    ownPublicHistory: makeOwnPublicHistoryPacket(source, 200)!,
  };
  bank.run(recovered, () => {
    expect(HorseMind.getStats(opponentId)?.hands).toBe(65);
  });
  expect(bank.receipt(recovered)).toMatchObject({ version: 2, historyCapped: true });
  HorseMind.reset();
});

it('reconstructs only this observer conditional river read after a fresh worker and refuses duplicate history', () => {
  const source = window(),
    base = source.hands[0];
  source.hands = Array.from({ length: 12 }, (_, i) => ({
    ...base,
    handId: `55555555-5555-4555-8555-${String(i + 1).padStart(12, '0')}`,
    handNumber: 1000001 + i,
    position: 'BB',
    playedAtMs: 100 + i,
    actions: [
      {
        seat: 1,
        userId: heroId,
        action: 'check',
        amount: 0,
        stage: 'river',
        timestamp: 10 + i * 2,
        isFullRaise: false,
      },
      {
        seat: 2,
        userId: opponentId,
        action: 'bet',
        amount: 10,
        stage: 'river',
        timestamp: 11 + i * 2,
        isFullRaise: true,
      },
    ],
  }));
  const packet = makeOwnPublicHistoryPacket(source, 200);
  expect(packet).not.toBeNull();
  for (let restart = 0; restart < 2; restart++) {
    const bank = new HorseObserverReads();
    const req = {
      ...decisionRequest(),
      ownPublicHistory: packet!,
      ownPublicHistoryState: 'available' as const,
    };
    for (let replay = 0; replay < 2; replay++)
      bank.run(req, () => {
        expect(HorseMind.getStats(opponentId)).toMatchObject({
          riverLastToActOpps: 12,
          riverLastToActBets: 12,
        });
        expect(HorseMind.riverLastToActRead(opponentId)).toMatchObject({
          opportunities: 12,
          bets: 12,
          rate: 1,
        });
      });
    bank.run(
      { ...decisionRequest(), gameState: { ...decisionRequest().gameState, gameVariant: 'plo5' } },
      () => expect(HorseMind.riverLastToActRead(opponentId)).toBeNull()
    );
  }
});

it('releases an acknowledged decoded graph while preserving exact original-window recovery', async () => {
  const load = vi.fn(async () => window());
  const cache = new HorseOwnPublicHistoryCache(load, () => 200);
  cache.forSnapshot(context(), 200);
  await new Promise<void>((done) => setImmediate(done));
  const original = cache.forSnapshot(context(), 200)!;
  cache.acknowledge(context(), 'f'.repeat(64));
  expect(cache.forSnapshot(context(), 200)).toEqual(original);
  cache.acknowledge(context(), original.digest);
  const entry = [...(cache as any).entries.values()][0];
  expect(entry.packet).toBeUndefined();
  expect(cache.state(context())).toBe('available');
  cache.acknowledge(context(), original.digest);
  expect(cache.forSnapshot(context(), 201)).toBeUndefined();
  cache.acknowledge(context(), null);
  expect(cache.forSnapshot(context(), 199)).toBeUndefined();
  const replay = cache.forSnapshot(context(), 202)!;
  expect(replay).toEqual(original);
  replay.hands[0]!.actions[0]!.amount = 999;
  expect(cache.forSnapshot(context(), 202)).toEqual(original);
  cache.acknowledge(context(), 'e'.repeat(64));
  expect(cache.forSnapshot(context(), 202)).toEqual(original);
  cache.acknowledge(context(), original.digest);
  expect(cache.forSnapshot(context(), 202)).toBeUndefined();
  expect(cache.state(context())).toBe('available');
  expect(load).toHaveBeenCalledTimes(1);
});

it('keeps acknowledgements independent between worker-client caches of the same public window', async () => {
  const load = vi.fn(async () => window());
  const left = new HorseOwnPublicHistoryCache(load, () => 200);
  const right = new HorseOwnPublicHistoryCache(load, () => 200);
  left.forSnapshot(context(), 200);
  right.forSnapshot(context(), 200);
  await new Promise<void>((done) => setImmediate(done));
  const original = left.forSnapshot(context(), 200)!;
  left.acknowledge(context(), original.digest);
  expect(left.forSnapshot(context(), 201)).toBeUndefined();
  expect(right.forSnapshot(context(), 201)).toEqual(original);
  right.acknowledge(context(), original.digest);
  left.acknowledge(context(), null);
  expect(left.forSnapshot(context(), 202)).toEqual(original);
  expect(right.forSnapshot(context(), 202)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(2);
});

it('reports only bounded main-cache scalar counts through ACK, recovery and eviction', async () => {
  const load = vi.fn(async (c: any) => {
    const w = window();
    w.context = c;
    for (const h of w.hands) {
      h.observerId = c.observerId;
      h.actions[0]!.userId = c.observerId;
      h.results[0]!.user_id = c.observerId;
    }
    return w;
  });
  const cache = new HorseOwnPublicHistoryCache(load, () => 200, 1);
  expect(cache.status()).toMatchObject({
    owner: 'main',
    entries: 0,
    retainedSerializedUtf8Bytes: 0,
  });
  cache.forSnapshot(context(), 200);
  expect(cache.status()).toMatchObject({ entries: 1, pendingCount: 1, decodedPacketCount: 0 });
  await new Promise<void>((done) => setImmediate(done));
  const p = cache.forSnapshot(context(), 200)!;
  const expected = Buffer.byteLength(JSON.stringify(p));
  expect(cache.status()).toMatchObject({
    pendingCount: 0,
    decodedPacketCount: 0,
    serializedPacketCount: 1,
    acknowledgedCount: 0,
    retainedSerializedUtf8Bytes: expected,
  });
  cache.acknowledge(context(), p.digest);
  expect(cache.status()).toMatchObject({
    decodedPacketCount: 0,
    serializedPacketCount: 1,
    acknowledgedCount: 1,
    retainedSerializedUtf8Bytes: expected,
  });
  const stringify = vi.spyOn(JSON, 'stringify').mockImplementation(() => {
    throw Error('status must not serialize');
  });
  try {
    expect(cache.status().retainedSerializedUtf8Bytes).toBe(expected);
  } finally {
    stringify.mockRestore();
  }
  cache.acknowledge(context(), null);
  expect(cache.status()).toMatchObject({
    acknowledgedCount: 0,
    serializedPacketCount: 1,
    retainedSerializedUtf8Bytes: expected,
  });
  cache.forSnapshot({ ...context(), observerId: opponentId }, 201);
  expect(cache.status()).toMatchObject({
    entries: 1,
    pendingCount: 1,
    retainedSerializedUtf8Bytes: 0,
  });
  expect(JSON.stringify(cache.status())).not.toMatch(/11111111|22222222|digest|hands|cards/);
});

const ampleHeap = () => ({
  heap_size_limit: 1024 ** 3,
  used_heap_size: 0,
  total_available_size: 1024 ** 3,
});
it('shares the encoded reservation ceiling across independent caches and refuses late resurrection', async () => {
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES, ampleHeap);
  let completeFirst!: (value: unknown) => void;
  const firstLoad = vi.fn(
    () =>
      new Promise((resolve) => {
        completeFirst = resolve;
      })
  );
  const secondLoad = vi.fn(async () => window());
  const first = new HorseOwnPublicHistoryCache(firstLoad, () => 200, 2048, budget);
  const second = new HorseOwnPublicHistoryCache(secondLoad, () => 200, 2048, budget);
  first.forSnapshot(context(), 200);
  first.forSnapshot(context(), 200);
  expect(firstLoad).toHaveBeenCalledTimes(1);
  second.forSnapshot(context(), 200);
  expect(budget.status().encodedBytes).toBeLessThanOrEqual(HISTORY_PACKET_MAX_BYTES);
  expect(first.status().entries).toBe(0); // legitimate aggregate FIFO eviction
  completeFirst(window());
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(first.status().entries).toBe(0);
  const packet = second.forSnapshot(context(), 200)!;
  expect(packet).toBeDefined();
  second.acknowledge(context(), packet.digest);
  const originalBytes = budget.status().encodedBytes;
  second.acknowledge(context(), null);
  expect(second.forSnapshot(context(), 200)).toEqual(packet);
  second.acknowledge(context(), '0'.repeat(64));
  expect(second.forSnapshot(context(), 200)).toEqual(packet);
  expect(secondLoad).toHaveBeenCalledTimes(1);
  expect(budget.status().encodedBytes).toBe(originalBytes);
  // Another client never supplies this client's ACK.
  first.acknowledge(context(), packet.digest);
  expect(second.forSnapshot(context(), 200)).toEqual(packet);
});
it('bounds eight real cache banks by one byte envelope while retaining individual ACK replay', async () => {
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES * 2, ampleHeap);
  const caches = Array.from(
    { length: 8 },
    () =>
      new HorseOwnPublicHistoryCache(
        async () => window(),
        () => 200,
        2048,
        budget
      )
  );
  for (const cache of caches) {
    cache.forSnapshot(context(), 200);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const packet = cache.forSnapshot(context(), 200)!;
    cache.acknowledge(context(), packet.digest);
    expect(budget.status().encodedBytes).toBeLessThanOrEqual(HISTORY_PACKET_MAX_BYTES * 2);
  }
  // Force enough pending reservations to evict actual ACKed originals.
  let finish!: (value: unknown) => void;
  const next = new HorseOwnPublicHistoryCache(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    () => 200,
    2048,
    budget
  );
  next.forSnapshot(context(), 200);
  let finishSecond!: (value: unknown) => void;
  const nextSecond = new HorseOwnPublicHistoryCache(
    () =>
      new Promise((resolve) => {
        finishSecond = resolve;
      }),
    () => 200,
    2048,
    budget
  );
  nextSecond.forSnapshot(context(), 200);
  expect(budget.status().encodedBytes).toBeLessThanOrEqual(HISTORY_PACKET_MAX_BYTES * 2);
  expect(caches.some((cache) => cache.status().entries === 0)).toBe(true);
  finish(window());
  finishSecond(window());
  await new Promise<void>((resolve) => setImmediate(resolve));
});
it('refuses admission with unavailable main heap headroom without loading or changing existing originals', async () => {
  let available = 1024 ** 3;
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES * 2, () => ({
    ...ampleHeap(),
    total_available_size: available,
  }));
  const load = vi.fn(async () => window());
  const cache = new HorseOwnPublicHistoryCache(load, () => 200, 2048, budget);
  cache.forSnapshot(context(), 200);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const packet = cache.forSnapshot(context(), 200)!;
  cache.acknowledge(context(), packet.digest);
  available = 0;
  const other = new HorseOwnPublicHistoryCache(load, () => 200, 2048, budget);
  enableBrainTelemetry();
  drainFires();
  expect(other.forSnapshot(context(), 200)).toBeUndefined();
  // Layer receipt (2026-11-05): the retention budget refused the load.
  expect(drainFires()).toEqual([{ feature: 'horse_history_retention_refused', fires: 1 }]);
  expect(other.status()).toMatchObject({ entries: 1, pendingCount: 0 });
  expect(other.state(context())).toBe('unavailable');
  expect(load).toHaveBeenCalledTimes(1);
  cache.acknowledge(context(), null);
  expect(cache.forSnapshot(context(), 200)).toBeUndefined();
  expect(cache.state(context())).toBe('unavailable');
  available = 1024 ** 3;
  expect(cache.forSnapshot(context(), 200)).toEqual(packet);
  expect(load).toHaveBeenCalledTimes(1);
});
it('releases unavailable load reservations and keeps the existing failure cooldown', async () => {
  let now = 200;
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES, ampleHeap);
  const load = vi.fn(async () => {
    throw Error('unavailable');
  });
  const cache = new HorseOwnPublicHistoryCache(load, () => now, 2048, budget);
  cache.forSnapshot(context(), now);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(budget.status().encodedBytes).toBe(0);
  expect(cache.state(context())).toBe('unavailable');
  cache.forSnapshot(context(), now);
  expect(load).toHaveBeenCalledTimes(1);
  now += 60_001;
  cache.forSnapshot(context(), now);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(load).toHaveBeenCalledTimes(2);
  expect(budget.status().encodedBytes).toBe(0);
});

it('keeps ACK authority independent when two banks retain the same original context', async () => {
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES * 2, ampleHeap);
  const load = vi.fn(async () => window());
  const a = new HorseOwnPublicHistoryCache(load, () => 200, 2048, budget);
  const b = new HorseOwnPublicHistoryCache(load, () => 200, 2048, budget);
  a.forSnapshot(context(), 200);
  b.forSnapshot(context(), 200);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const original = a.forSnapshot(context(), 200)!;
  a.acknowledge(context(), original.digest);
  expect(a.forSnapshot(context(), 200)).toBeUndefined();
  expect(b.forSnapshot(context(), 200)).toEqual(original);
  b.acknowledge(context(), original.digest);
  a.acknowledge(context(), null);
  expect(a.forSnapshot(context(), 200)).toEqual(original);
  expect(b.forSnapshot(context(), 200)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(2);
});
it('releases invalid-window reservations without displacing the existing cooldown', async () => {
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES, ampleHeap);
  const load = vi.fn(async () => ({ unavailable: true }));
  const a = new HorseOwnPublicHistoryCache(load, () => 200, 2048, budget);
  a.forSnapshot(context(), 200);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(budget.status()).toMatchObject({ encodedBytes: 0, reservations: 0 });
  expect(a.state(context())).toBe('unavailable');
  a.forSnapshot(context(), 201);
  expect(load).toHaveBeenCalledTimes(1);
});

it('disposes only its owned claims and never reloads a terminal cache', async () => {
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES * 2, ampleHeap);
  const load = vi.fn(async () => window());
  const a = new HorseOwnPublicHistoryCache(load, () => 200, 2048, budget);
  const b = new HorseOwnPublicHistoryCache(load, () => 200, 2048, budget);
  a.forSnapshot(context(), 200);
  b.forSnapshot(context(), 200);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const original = b.forSnapshot(context(), 200)!;
  b.acknowledge(context(), original.digest);
  const bytes = Buffer.byteLength(JSON.stringify(original));
  a.dispose();
  a.dispose();
  expect(budget.status()).toMatchObject({ encodedBytes: bytes, reservations: 1 });
  expect(a.state(context())).toBe('unavailable');
  expect(a.forSnapshot(context(), 201)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(2);
  b.acknowledge(context(), null);
  expect(b.forSnapshot(context(), 200)).toEqual(original);
  b.dispose();
  expect(budget.status()).toMatchObject({ encodedBytes: 0, reservations: 0 });
});

it.each(['clone', 'parse', 'ack'] as const)(
  'admits retained %s before allocating and preserves the original on refusal',
  async (operation) => {
    let available = 1024 ** 3;
    const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES * 2, () => ({
      ...ampleHeap(),
      total_available_size: available,
    }));
    const load = vi.fn(async () => window());
    const cache = new HorseOwnPublicHistoryCache(load, () => 200, 2048, budget);
    cache.forSnapshot(context(), 200);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const ctx = context();
    const original = cache.forSnapshot(ctx, 200)!;
    if (operation === 'parse') {
      cache.acknowledge(context(), original.digest);
      cache.acknowledge(context(), null);
    }
    const before = budget.status();
    available = 0;
    const allocate =
      operation === 'clone'
        ? vi.spyOn(globalThis, 'structuredClone')
        : operation === 'parse'
          ? vi.spyOn(JSON, 'parse')
          : vi.spyOn(JSON, 'stringify');
    if (operation === 'ack') cache.acknowledge(ctx, original.digest);
    else expect(cache.forSnapshot(ctx, 200)).toBeUndefined();
    if (operation === 'ack')
      expect(
        (allocate.mock.calls as unknown[][]).some(
          ([value]) => !!value && typeof value === 'object' && 'hands' in value
        )
      ).toBe(false);
    else expect(allocate).not.toHaveBeenCalled();
    allocate.mockRestore();
    expect(budget.status()).toEqual(before);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.status()).toMatchObject({
      entries: 1,
      decodedPacketCount: 0,
      serializedPacketCount: 1,
      acknowledgedCount: operation === 'ack' ? 1 : 0,
    });
    if (operation !== 'ack') expect(cache.state(context())).toBe('unavailable');
    available = 1024 ** 3;
    if (operation === 'ack') {
      cache.acknowledge(ctx, original.digest);
      expect(cache.status()).toMatchObject({
        decodedPacketCount: 0,
        serializedPacketCount: 1,
        acknowledgedCount: 1,
      });
      expect(load).toHaveBeenCalledTimes(1);
    }
    cache.acknowledge(context(), null);
    expect(cache.forSnapshot(context(), 199)).toBeUndefined();
    const recovered = cache.forSnapshot(context(), 200)!;
    expect(recovered).toEqual(original);
    expect(recovered).not.toBe(original);
    cache.acknowledge(context(), recovered.digest);
    expect(cache.status()).toMatchObject({
      decodedPacketCount: 0,
      serializedPacketCount: 1,
      acknowledgedCount: 1,
    });
    expect(cache.forSnapshot(context(), 200)).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
    cache.dispose();
  }
);

it('counts the entry-bound eviction of its oldest entry (layer receipt, 2026-11-05)', () => {
  const load = vi.fn(() => new Promise<unknown>(() => undefined));
  const cache = new HorseOwnPublicHistoryCache(load, () => 200, 1);
  enableBrainTelemetry();
  drainFires();
  expect(cache.forSnapshot(context(), 200)).toBeUndefined();
  expect(
    drainFires().find((r) => r.feature === 'horse_history_cache_entry_bound_evicted')
  ).toBeUndefined();
  expect(cache.forSnapshot({ ...context(), observerId: opponentId }, 200)).toBeUndefined();
  expect(drainFires()).toEqual([{ feature: 'horse_history_cache_entry_bound_evicted', fires: 1 }]);
  expect(cache.status().entries).toBe(1);
});

// #9693 follow-up (2026-11-07): a live decision context carries its original
// speed/ante domain (version 2). Its own history loads when every hand proves
// that domain; a legacy hand without one is never admitted into the partition.
const tableNone = { version: 1, speed: 'table', ante: 'none' } as const;
const domainContext = () => ({ ...context(), version: 2 as const, publicMemoryDomain: tableNone });
const domainWindow = () => {
  const source = window();
  return {
    ...source,
    context: domainContext(),
    hands: source.hands.map((h) => ({ ...h, publicMemoryDomain: tableNone })),
  };
};
it('a version-2 context accepts a window whose every hand proves its speed/ante domain', () => {
  const packet = makeOwnPublicHistoryPacket(domainWindow(), 200)!;
  expect(packet).not.toBeNull();
  expect(packet.hands[0].publicMemoryDomain).toEqual(tableNone);
  expect(ownPublicHistoryIsValid(packet, domainContext(), 200)).toBe(true);
  // The v1 unpartitioned context never reads a partitioned window and vice versa.
  expect(ownPublicHistoryIsValid(packet, context(), 200)).toBe(false);
  const retained = JSON.parse(horseJournalJson(packet));
  expect(ownPublicHistoryIsValid(retained, domainContext(), 200)).toBe(true);
});
it("the digest covers each hand's domain", () => {
  const packet = makeOwnPublicHistoryPacket(domainWindow(), 200)!;
  const changed = structuredClone(packet);
  changed.hands[0].publicMemoryDomain = { ...tableNone, ante: 'big_blind' };
  expect(ownPublicHistoryIsValid(changed, domainContext(), 201)).toBe(false);
});
it.each(['legacy_untagged', 'other_speed', 'other_ante', 'malformed'])(
  'a version-2 context refuses a window with a %s hand instead of guessing its rules',
  (fault) => {
    const source: any = domainWindow();
    if (fault === 'legacy_untagged') delete source.hands[0].publicMemoryDomain;
    if (fault === 'other_speed')
      source.hands[0].publicMemoryDomain = { ...tableNone, speed: 'lightning' };
    if (fault === 'other_ante')
      source.hands[0].publicMemoryDomain = { ...tableNone, ante: 'individual' };
    if (fault === 'malformed')
      source.hands[0].publicMemoryDomain = { speed: 'table', ante: 'none' };
    expect(makeOwnPublicHistoryPacket(source, 200)).toBeNull();
  }
);
it('a version-2 context accepts an empty partitioned window', () => {
  const packet = makeOwnPublicHistoryPacket({ ...domainWindow(), hands: [], capped: true }, 200);
  expect(packet).not.toBeNull();
  expect(ownPublicHistoryIsValid(packet, domainContext(), 200)).toBe(true);
});
it('a version-1 context keeps accepting untagged hands and tolerates a tagged one', () => {
  expect(makeOwnPublicHistoryPacket(window(), 200)).not.toBeNull();
  const tagged = { ...window(), hands: domainWindow().hands };
  expect(makeOwnPublicHistoryPacket(tagged, 200)).not.toBeNull();
  const malformed: any = window();
  malformed.hands[0].publicMemoryDomain = { speed: 'table' };
  expect(makeOwnPublicHistoryPacket(malformed, 200)).toBeNull();
});
it('the cache yields a version-2 packet to a version-2 snapshot (the live decision path since #9693)', async () => {
  const cache = new HorseOwnPublicHistoryCache(
    async () => domainWindow(),
    () => 200
  );
  try {
    expect(cache.forSnapshot(domainContext(), 200)).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const packet = cache.forSnapshot(domainContext(), 201)!;
    expect(packet).toBeDefined();
    expect(packet.context).toEqual(domainContext());
    expect(cache.provenance(domainContext(), 201)).toMatchObject({
      state: 'available',
      reason: 'packet_ready',
    });
    // Another domain is another partition: nothing is shared across it.
    const lightning = {
      ...domainContext(),
      publicMemoryDomain: { ...tableNone, speed: 'lightning' as const },
    };
    expect(cache.forSnapshot(lightning, 201)).toBeUndefined();
  } finally {
    cache.dispose();
  }
});
it('a version-2 snapshot given a legacy untagged window stays explicitly unavailable', async () => {
  const cache = new HorseOwnPublicHistoryCache(
    async () => ({ ...window(), context: domainContext() }),
    () => 200
  );
  try {
    expect(cache.forSnapshot(domainContext(), 200)).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(cache.forSnapshot(domainContext(), 201)).toBeUndefined();
    expect(cache.provenance(domainContext(), 201)).toMatchObject({
      state: 'unavailable',
      reason: 'invalid_window',
    });
  } finally {
    cache.dispose();
  }
});
it('the worker accepts a version-2 own-history packet and learns from it', () => {
  const bank = new HorseObserverReads(2048, 4096, () => 50);
  const request = decisionRequest();
  request.gameState.publicMemoryDomain = tableNone;
  expect(horseObserverReadContextFromRequest(request)).toEqual(domainContext());
  request.ownPublicHistoryState = 'pending';
  bank.run(request, () => {});
  const next = {
    ...request,
    requestId: request.requestId + 1,
    decisionTimeMs: request.decisionTimeMs + 1,
    ownPublicHistory: makeOwnPublicHistoryPacket(domainWindow(), 200)!,
  };
  bank.run(next, () => {
    expect(HorseMind.getStats(opponentId)).toMatchObject({ hands: 1, folds: 1 });
  });
  expect(bank.receipt(next)).toMatchObject({ version: 2, history: 'own_public_window' });
  HorseMind.reset();
});

it('stores acknowledged serialized history payloads as off-heap UTF-8 Buffers while preserving exact retainedBytes and restart recovery (1e532243 Phase 5)', async () => {
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES * 2, ampleHeap);
  const cache = new HorseOwnPublicHistoryCache(
    async () => window(),
    () => 200,
    2048,
    budget
  );
  try {
    expect(cache.forSnapshot(context(), 200)).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const original = cache.forSnapshot(context(), 200)!;
    const expectedBytes = Buffer.byteLength(JSON.stringify(original), 'utf8');

    cache.acknowledge(context(), original.digest);
    expect(cache.status()).toMatchObject({
      entries: 1,
      decodedPacketCount: 0,
      serializedPacketCount: 1,
      acknowledgedCount: 1,
      retainedSerializedUtf8Bytes: expectedBytes,
    });
    expect(budget.status().encodedBytes).toBe(expectedBytes);

    // Verify internal retained payload is an off-heap Node Buffer, not a V8 heap string.
    const internalEntries = (cache as unknown as { entries: Map<string, any> }).entries;
    const retainedEntry = [...internalEntries.values()][0];
    expect(retainedEntry.packet).toBeUndefined();
    expect(Buffer.isBuffer(retainedEntry.serialized?.payload)).toBe(true);
    expect(retainedEntry.serialized.payload.byteLength).toBe(expectedBytes);
    expect(retainedEntry.serialized.json).toBeUndefined();

    // Restart / eviction recovery (#9387): null ACK restores the exact original packet from the Buffer.
    cache.acknowledge(context(), null);
    const recovered = cache.forSnapshot(context(), 201)!;
    expect(recovered).toEqual(original);
    expect(ownPublicHistoryIsValid(recovered, context(), 201)).toBe(true);
  } finally {
    cache.dispose();
  }
});

it('serializes loaded history payloads immediately to off-heap Buffers before ACK so unacknowledged entries never pin decoded graphs in V8 Old Space (5dce66d5)', async () => {
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES * 2, ampleHeap);
  const cache = new HorseOwnPublicHistoryCache(
    async () => window(),
    () => 200,
    2048,
    budget
  );
  try {
    expect(cache.forSnapshot(context(), 200)).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));

    // Before any forSnapshot() read or acknowledge(), the entry must already live off-heap.
    const internalEntries = (cache as unknown as { entries: Map<string, any> }).entries;
    const loadedEntry = [...internalEntries.values()][0];
    expect(loadedEntry.packet).toBeUndefined();
    expect(Buffer.isBuffer(loadedEntry.serialized?.payload)).toBe(true);
    expect(cache.status()).toMatchObject({
      entries: 1,
      decodedPacketCount: 0,
      serializedPacketCount: 1,
      acknowledgedCount: 0,
      retainedSerializedUtf8Bytes: loadedEntry.serialized.payload.byteLength,
    });

    const first = cache.forSnapshot(context(), 200)!;
    expect(ownPublicHistoryIsValid(first, context(), 200)).toBe(true);
    first.hands[0]!.actions[0]!.amount = 123456;
    const second = cache.forSnapshot(context(), 200)!;
    expect(second.hands[0]!.actions[0]!.amount).not.toBe(123456);

    // acknowledge() must not serialize the packet a second time.
    const ctx = context();
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      cache.acknowledge(ctx, second.digest);
      expect(
        (stringify.mock.calls as unknown[][]).some(
          ([value]) => !!value && typeof value === 'object' && 'hands' in value
        )
      ).toBe(false);
    } finally {
      stringify.mockRestore();
    }
    expect(cache.status()).toMatchObject({
      entries: 1,
      decodedPacketCount: 0,
      serializedPacketCount: 1,
      acknowledgedCount: 1,
    });
  } finally {
    cache.dispose();
  }
});

it('maintains exact O(1) status() counters across load, ack, null-ack, eviction, and dispose and produces canonical key-order-invariant streamed SHA-256 digests (1e532243 Phase 6)', async () => {
  const budget = new HorseHistoryRetentionBudget(HISTORY_PACKET_MAX_BYTES * 4, ampleHeap);
  const w1 = window();
  const reverseKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(reverseKeys);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .reverse()
          .map((k) => [k, reverseKeys((v as Record<string, unknown>)[k])])
      );
    }
    return v;
  };
  const reorderedW1 = reverseKeys(w1);
  const p1 = makeOwnPublicHistoryPacket(w1, 200)!;
  const p1Reordered = makeOwnPublicHistoryPacket(reorderedW1, 200)!;
  expect(p1).not.toBeNull();
  expect(p1Reordered.digest).toBe(p1.digest);

  const ctx2 = { ...context(), dealtCount: 4 };
  const w2 = { ...w1, context: ctx2, hands: [] };
  const ctx3 = { ...context(), dealtCount: 3 };
  const w3 = { ...w1, context: ctx3, hands: [] };
  const byDealt = new Map<number, unknown>([
    [w1.context.dealtCount, w1],
    [4, w2],
    [3, w3],
  ]);
  // maxEntries = 2 exercises FIFO entry eviction alongside load/ack/null-ack/dispose.
  const cache = new HorseOwnPublicHistoryCache(
    async (ctx) => byDealt.get(ctx.dealtCount),
    () => 200,
    2,
    budget
  );
  const assertExactStatus = () => {
    const internal = (cache as unknown as { entries: Map<string, any> }).entries;
    let decodedPacketCount = 0;
    let serializedPacketCount = 0;
    let acknowledgedCount = 0;
    let pendingCount = 0;
    let retainedSerializedUtf8Bytes = 0;
    for (const e of internal.values()) {
      if (e.packet) decodedPacketCount++;
      if (e.serialized) {
        serializedPacketCount++;
        retainedSerializedUtf8Bytes += e.serialized.utf8Bytes;
      }
      if (e.acknowledged) acknowledgedCount++;
      if (!e.settled) pendingCount++;
    }
    expect(cache.status()).toEqual({
      owner: 'main',
      entries: internal.size,
      maxEntries: 2,
      decodedPacketCount,
      serializedPacketCount,
      acknowledgedCount,
      pendingCount,
      retainedSerializedUtf8Bytes,
    });
  };
  try {
    cache.forSnapshot(context(), 200);
    assertExactStatus();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assertExactStatus();

    const loaded1 = cache.forSnapshot(context(), 200)!;
    cache.acknowledge(context(), loaded1.digest);
    assertExactStatus();

    cache.forSnapshot(ctx2, 200);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assertExactStatus();

    // Third context evicts the oldest (acknowledged/serialized) entry cleanly.
    cache.forSnapshot(ctx3, 200);
    assertExactStatus();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assertExactStatus();

    // Null ACK decrements acknowledgedCount without corrupting counters.
    const loaded2 = cache.forSnapshot(ctx2, 200)!;
    cache.acknowledge(ctx2, loaded2.digest);
    assertExactStatus();
    cache.acknowledge(ctx2, null);
    assertExactStatus();
  } finally {
    cache.dispose();
    assertExactStatus();
  }
});
