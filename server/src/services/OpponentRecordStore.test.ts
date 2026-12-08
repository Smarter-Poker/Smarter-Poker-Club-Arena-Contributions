/** THE ONE OPPONENT RECORD in the store (opponentRecordIsOnePerPlayer): one writer, crash rebuild, all-family load, no DB in decide. */
import { describe, expect, it, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import {
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import { OPPONENT_RECORD_CONSTANTS } from '../engine/opponentRecord/OpponentRecordConstants.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  setOpponentRecordSections,
  type HudHandRecord,
} from '../engine/opponentHud/OpponentHudProfile.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
/** a public hand row: n players, the first raises, the rest fold or call; speed and game vary with the id */
function row(
  id: number,
  users: number[],
  at: number,
  family = 'plo5',
  speed: 'table' | 'lightning' = 'table'
) {
  return {
    id: H(id),
    created_at: new Date(at).toISOString(),
    game_variant: family,
    tournament_id: id % 7 === 0 ? H(900_000 + id) : null,
    big_blind: 2,
    button_seat: 1,
    public_memory_domain: { version: 1, speed, ante: 'none' },
    players: users.map((u, i) => ({ seat: i + 1, userId: U(u), stack: 400 })),
    actions: [
      { seat: 1, userId: U(users[0]!), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(users[1]!), stage: 'preflop', action: 'bb', amount: 2 },
      {
        seat: 1,
        userId: U(users[0]!),
        stage: 'preflop',
        action: id % 3 ? 'raise' : 'call',
        amount: 6,
      },
      ...users.slice(1).map((u, i) => ({
        seat: i + 2,
        userId: U(u),
        stage: 'preflop',
        action: (id + i) % 2 ? 'fold' : 'call',
        amount: 0,
      })),
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: U(users[0]!), amount: 8 }],
  };
}
const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
afterEach(() => setOpponentRecordSections(false));

describe('the one record has one writer, and a crash rebuild is bit-identical (SJ3b)', () => {
  // 600 hands of player 1 over two games, three table sizes, table and Lightning, cash and tournament
  const hands = Array.from({ length: 600 }, (_, i) =>
    row(
      i + 1,
      [1, 2, 3, 4, 5, 6, 7].slice(0, 2 + (i % 6)),
      T0 + i * 1000,
      i % 4 === 0 ? 'nlh' : 'plo5',
      i % 5 === 0 ? 'lightning' : 'table'
    )
  );
  const build = (order: typeof hands, checkpointAt?: number) => {
    setOpponentRecordSections(true);
    const prof = { plo5: emptyHudProfile(U(1), 'plo5'), nlh: emptyHudProfile(U(1), 'nlh') };
    let applied = 0;
    for (const r of order) {
      const rec = handRecordFromRow(r) as HudHandRecord;
      applyHudHand(prof[rec.family as 'plo5' | 'nlh'], rec);
      if (checkpointAt !== undefined && ++applied === checkpointAt) {
        // the checkpoint is only a cache: persist, "crash", reload it from its JSON, then catch up from history
        prof.plo5 = JSON.parse(JSON.stringify(prof.plo5));
        prof.nlh = JSON.parse(JSON.stringify(prof.nlh));
      }
    }
    return { plo5: prof.plo5.orec, nlh: prof.nlh.orec };
  };
  it('live order vs checkpoint after N unpersisted hands + catch-up from hand_history (oldest first, with overlap)', () => {
    // live arrival: tables interleave, so accepted order is not created_at order
    const live = [...hands].sort(
      (a, b) =>
        (Number(a.id.slice(-3)) % 3) - (Number(b.id.slice(-3)) % 3) ||
        a.created_at.localeCompare(b.created_at)
    );
    const truth = sha(build(live));
    for (const N of [1, 50, 500]) {
      const before = live.slice(0, 600 - N);
      // the catch-up re-reads hand_history from the oldest unpersisted hand (less a slack, so it overlaps what the
      // checkpoint already holds) in created_at order: the overlap is refused as duplicate, nothing is missed
      const lost = live.slice(600 - N);
      const from = lost.reduce(
        (m, r) => (r.created_at < m ? r.created_at : m),
        lost[0]!.created_at
      );
      const slack = new Date(Date.parse(from) - 40_000).toISOString();
      const catchUp = hands.filter((r) => r.created_at >= slack);
      expect(sha(build([...before, ...catchUp], before.length))).toBe(truth);
    }
  });
  it('the record has a section per (cash|tournament, size, table|lightning) and none while the option is off', () => {
    const on = build(hands);
    expect(Object.keys(on.plo5!.ctx).length).toBeGreaterThan(3);
    expect(Object.keys(on.nlh!.ctx).some((k) => k.endsWith('.lightning'))).toBe(true);
    setOpponentRecordSections(false);
    const p = emptyHudProfile(U(1), 'plo5');
    for (const r of hands) {
      const rec = handRecordFromRow(r) as HudHandRecord;
      if (rec.family === 'plo5') applyHudHand(p, rec);
    }
    expect(p.orec).toBeUndefined();
    expect('speed' in (handRecordFromRow(hands[0]) as object)).toBe(false);
  });
});

function fakeDeps(stored: Map<string, HudStoredRow>) {
  for (const fam of ['plo4', 'plo5', 'nlh'])
    stored.set(`${fam}|*`, {
      user_id: '*',
      family: fam,
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    } as HudStoredRow);
  const reads: string[] = [];
  const deps: OpponentHudStoreDeps & { reads: string[] } = {
    async read(ids, family) {
      if (ids.includes(U(1))) reads.push(family);
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [];
    },
    async upsert() {
      return [];
    },
    now: () => T0 + 1000,
    reads,
  };
  return deps;
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
function storedRow(user: number, family: 'plo4' | 'plo5' | 'nlh', n: number): HudStoredRow {
  setOpponentRecordSections(true);
  const p = emptyHudProfile(U(user), family);
  for (let i = 0; i < n; i++)
    applyHudHand(
      p,
      handRecordFromRow(
        row(50_000 + i, [user, 99], T0 - 86_400_000 + i * 1000, family)
      ) as HudHandRecord
    );
  setOpponentRecordSections(false);
  return {
    user_id: U(user),
    family,
    version: 1,
    hands: p.hands,
    wm_ms: p.wm,
    profile: p,
  } as HudStoredRow;
}

describe('the record loads at sit for every family and a decision never waits (SJ2d, SJ5)', () => {
  it('a seated player with PLO4 and NLH rows and no PLO5 row is read on his first PLO5 decision, from the cache only', async () => {
    const stored = new Map<string, HudStoredRow>([
      [`plo4|${U(1)}`, storedRow(1, 'plo4', 300)],
      [`nlh|${U(1)}`, storedRow(1, 'nlh', 200)],
    ]);
    const deps = fakeDeps(stored);
    const store = new OpponentHudStore(deps);
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: { omahaOpponentLifetimeHud: 'on', opponentRecordIsOnePerPlayer: 'on' },
      },
    });
    await flush();
    expect(store.recordOn()).toBe(true);
    const { warmOpponentHudSeats } = await import('./OpponentHudStore.js');
    warmOpponentHudSeats([U(1)], 'plo5', false, 'sit');
    await flush();
    expect(new Set(deps.reads)).toEqual(new Set(['plo4', 'plo5', 'nlh']));
    const before = deps.reads.length;
    const ctx = {
      gameVariant: 'plo5',
      gameMode: 'cash',
      players: [
        { user_id: U(1), seat: 1 },
        { user_id: U(2), seat: 2 },
      ],
      dealtSeatIds: [1, 2],
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    };
    expect(opponentRecordSnapshotField(ctx, U(2)).opponentRecord!.opponents[U(1)]).not.toBeNull();
    const rho = Object.fromEntries(
      [
        'vpip',
        'pfr',
        'rfi',
        'threeBet',
        'foldTo3Bet',
        'betCheckedTo',
        'foldToBet',
        'riverCall',
      ].map((k) => [k, 0.5])
    );
    const field = store.recordPacketFor({
      family: 'plo5',
      mode: 'cash',
      size: 'hu',
      speed: 'table',
      heroId: U(2),
      opponentIds: [U(1), U(2)],
      constants: {
        ...OPPONENT_RECORD_CONSTANTS,
        version: 'test',
        rhoContext: rho as never,
        rhoGame: rho as never,
      },
    });
    // the decision field is built from the cache: no database read happened for it
    expect(deps.reads.length).toBe(before);
    const read = field.opponentRecord!.opponents[U(1)];
    expect(read).not.toBeNull();
    expect(read!.pfr.n[0]).toBe(0);
    expect(read!.pfr.n[1] + read!.pfr.n[2]).toBeGreaterThan(0);
    setOpponentHudStoreForTest(null);
  });
  it('off: no field, no extra family read', async () => {
    const stored = new Map<string, HudStoredRow>();
    const deps = fakeDeps(stored);
    const store = new OpponentHudStore(deps);
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: { omahaOpponentLifetimeHud: 'on' },
      },
    });
    await flush();
    const { warmOpponentHudSeats } = await import('./OpponentHudStore.js');
    warmOpponentHudSeats([U(1)], 'plo5', false, 'sit');
    await flush();
    expect(deps.reads.every((f) => f === 'plo5')).toBe(true);
    expect(
      opponentRecordSnapshotField({ gameVariant: 'plo5', players: [{ user_id: U(1) }] }, U(2))
    ).toEqual({});
    setOpponentHudStoreForTest(null);
  });
});
