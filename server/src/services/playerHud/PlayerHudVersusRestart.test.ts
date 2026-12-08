/**
 * VERSUS YOU SURVIVES AN ENGINE RESTART (2026-12-05, lane 1).
 *
 * The engine cuts over every three hours (CLAUDE.md section 13), and every cutover starts a new process with an
 * empty memory. A viewer's Versus You records are not rebuilt from hand history (the hand record does not say who
 * held HUD access when a past hand was dealt), so they must be saved as they accrue and read back by the next
 * process. That is player_hud_versus_profiles (migration 20261203195942): one row per (game family, viewer,
 * opponent), written in batches on the store's timer and at the graceful stop, never per hand, read on demand when
 * a seated viewer with access is served, and forgotten 90 days after the pair last met (pruned inside the save
 * path, no scheduled job). These tests pin that whole round trip on a fake that mirrors the migration's
 * compare-and-swap, so it cannot quietly become memory only again:
 *
 *   - save and load: what one store saves is exactly what another store reads;
 *   - restart: a new process (a new store instance on the same table) serves the records the old one flushed at
 *     its graceful stop, and adds its own hands on top, each hand once;
 *   - gate off: with the HUD's rollout off nothing is read, counted or written, whatever is called;
 *   - Horse decisions: recording Versus You leaves the lifetime store's parsed hand (the only input Horse decisions
 *     read, see TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts) exactly as it was handed over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractHandDeltas,
  handRecordFromRow,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import {
  observedSeat,
  addObservedDetail,
  observedFor,
  applyObservedCounts,
  emptyObservedProfile,
  validObservedProfile,
} from './PlayerHudObserved.js';
import type { PlayerHudPlayerPacket } from './PlayerHudContract.js';
import { fixtureRow, U, H } from './PlayerHudFormatFixtures.js';
import { setPlayerHudOptionForTest } from './PlayerHudOption.js';
import {
  PLAYER_HUD_PERSIST_MS,
  PlayerHudFormatStore,
  PLAYER_HUD_OBSERVATION_FLUSH_MS,
  notePlayerHudEntitledViewer,
  persistPlayerHudBeforeExit,
  playerHudOnAcceptedHand,
  setPlayerHudFormatStoreForTest,
  versusStats,
  warmPlayerHudSeats,
  type PlayerHudFormatStoreDeps,
  type PlayerHudSaveRow,
  type PlayerHudStoredRow,
} from './PlayerHudFormatStore.js';

/** One stored table with the migration's compare-and-swap (base_rev 0: no row yet). */
class FakeTable {
  rows = new Map<string, { rev: number; profile: unknown }>();
  reads: string[][] = [];
  writes: PlayerHudSaveRow[][] = [];
  deps = {
    read: async (keys: string[]): Promise<PlayerHudStoredRow[]> => {
      this.reads.push([...keys]);
      return keys
        .filter((k) => this.rows.has(k))
        .map((k) => ({
          k,
          rev: this.rows.get(k)!.rev,
          profile: structuredClone(this.rows.get(k)!.profile),
        }));
    },
    upsert: async (rows: PlayerHudSaveRow[]): Promise<string[]> => {
      this.writes.push(structuredClone(rows));
      const refused: string[] = [];
      for (const r of rows) {
        const cur = this.rows.get(r.k);
        if (cur ? cur.rev === r.base_rev : r.base_rev === 0)
          this.rows.set(r.k, { rev: r.base_rev + 1, profile: structuredClone(r.profile) });
        else refused.push(r.k);
      }
      return refused;
    },
    prune: async (): Promise<number> => 0,
  };
}

interface Db {
  format: FakeTable;
  versus: FakeTable;
}
const db = (): Db => ({ format: new FakeTable(), versus: new FakeTable() });
let tokens = 0;
const deps = (d: Db): PlayerHudFormatStoreDeps => ({
  format: d.format.deps,
  versus: d.versus.deps,
  now: () => Date.now(),
  token: () => `tok-${++tokens}`,
});
/** a new engine process: a new store on the same database */
const engineProcess = (d: Db): PlayerHudFormatStore => {
  const s = new PlayerHudFormatStore(deps(d));
  s.setArmed(true);
  return s;
};
const settle = () => vi.advanceTimersByTimeAsync(0);

/** three-handed 50/100: the button shoves, the small blind folds, the big blind calls and wins at showdown */
const shove = (id: number) =>
  fixtureRow({
    id,
    button: 1,
    stacks: { 1: 800, 2: 2000, 3: 1500 },
    acts: [
      [2, 'sb', 50],
      [3, 'bb', 100],
      [1, 'all_in'],
      [2, 'fold'],
      [3, 'call', 700],
    ],
    board: ['2c', '7d', '9h', 'Ks', '3c'],
    showdown: [1, 3],
    winners: [3],
  });
const VIEWER = U(3);
const vk = (opponent: number) => `nlh|${VIEWER}|${U(opponent)}`;
const row = (rows: { id: string; n: number; hits: number }[] | null, id: string) =>
  rows?.find((r) => r.id === id);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  tokens = 0;
});
afterEach(() => {
  setPlayerHudOptionForTest(null);
  setPlayerHudFormatStoreForTest(null);
  vi.useRealTimers();
});

describe('Versus You is saved as it accrues and read back', () => {
  it('save and load: a second store reads exactly what the first one saved', async () => {
    const d = db();
    const a = engineProcess(d);
    a.noteEntitledViewer(VIEWER);
    for (let h = 1; h <= 4; h++) a.onAcceptedHand(shove(h));
    await settle();
    // nothing is written per hand
    expect(d.versus.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect([...d.versus.rows.keys()].sort()).toEqual([vk(1), vk(2)]);
    const stored = d.versus.rows.get(vk(1))!.profile as {
      viewer: string;
      opponent: string;
      family: string;
    };
    expect(stored).toMatchObject({ viewer: VIEWER, opponent: U(1), family: 'nlh' });

    const b = engineProcess(d);
    b.noteEntitledViewer(VIEWER);
    b.warm([U(1), U(2), VIEWER], 'nlh', 'cash', [VIEWER]);
    await settle();
    for (const opp of [1, 2])
      expect(b.versusStats(VIEWER, U(opp), 'nlh')).toEqual(a.versusStats(VIEWER, U(opp), 'nlh'));
    expect(row(b.versusStats(VIEWER, U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 4, hits: 4 });
    expect(row(b.versusStats(VIEWER, U(1), 'nlh'), 'vs.showdownLost')).toMatchObject({
      n: 4,
      hits: 4,
    });
    a.setArmed(false);
    b.setArmed(false);
  });

  it('restart: the records flushed at the graceful stop are served by the next process, which adds to them', async () => {
    const d = db();
    const old = engineProcess(d);
    setPlayerHudFormatStoreForTest(old);
    setPlayerHudOptionForTest(true);
    old.noteEntitledViewer(VIEWER);
    for (let h = 1; h <= 3; h++) old.onAcceptedHand(shove(h));
    await settle();
    // the cutover: no 30-minute save has run, the graceful stop saves everything
    expect(d.versus.writes).toEqual([]);
    await persistPlayerHudBeforeExit();
    expect(d.versus.rows.size).toBe(2);
    setPlayerHudFormatStoreForTest(null);

    // the new process: empty memory, same database
    const next = engineProcess(d);
    setPlayerHudFormatStoreForTest(next);
    setPlayerHudOptionForTest(true);
    // the viewer is served (the packet route notes him and warms the table), and the records are there
    notePlayerHudEntitledViewer(VIEWER);
    warmPlayerHudSeats([U(1), U(2), VIEWER], 'nlh', 'cash', [VIEWER]);
    await settle();
    expect(row(versusStats(VIEWER, U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 3 });
    // play continues on the new process; a hand the old one already counted is not counted again
    const replay = shove(3);
    const { id, created_at, ...rest } = replay;
    playerHudOnAcceptedHand(rest, id as string, created_at as string);
    for (let h = 4; h <= 5; h++) {
      const r = shove(h);
      const { id: hid, created_at: at, ...body } = r;
      playerHudOnAcceptedHand(body, hid as string, at as string);
    }
    expect(row(versusStats(VIEWER, U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 5 });
    await persistPlayerHudBeforeExit();
    expect((d.versus.rows.get(vk(1))!.profile as { hands: number }).hands).toBe(5);
    expect(d.versus.rows.get(vk(1))!.rev).toBe(2);
  });

  it('only a viewer the packet route noted (seated, with access) gets records: nobody else is saved', async () => {
    const d = db();
    const s = engineProcess(d);
    s.onAcceptedHand(shove(1));
    await settle();
    await s.persist(true);
    expect(d.versus.reads).toEqual([]);
    expect(d.versus.writes).toEqual([]);
    expect(d.format.rows.size).toBe(3);
    s.setArmed(false);
  });
});

describe('with the rollout off', () => {
  it('nothing is read, counted or written, whatever is called', async () => {
    const d = db();
    const s = new PlayerHudFormatStore(deps(d));
    setPlayerHudFormatStoreForTest(s);
    setPlayerHudOptionForTest(false);
    notePlayerHudEntitledViewer(VIEWER);
    warmPlayerHudSeats([U(1), U(2), VIEWER], 'nlh', 'cash', [VIEWER]);
    const r = shove(1);
    const { id, created_at, ...rest } = r;
    playerHudOnAcceptedHand(rest, id as string, created_at as string);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS * 2);
    await persistPlayerHudBeforeExit();
    expect(versusStats(VIEWER, U(1), 'nlh')).toBeNull();
    expect(d.versus.reads).toEqual([]);
    expect(d.versus.writes).toEqual([]);
    expect(d.format.reads).toEqual([]);
    expect(d.format.writes).toEqual([]);
    expect(s.stats().versusProfiles).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('Horse decision inputs', () => {
  const deepFreeze = <T>(x: T): T => {
    if (x && typeof x === 'object' && !Object.isFrozen(x)) {
      Object.freeze(x);
      for (const v of Object.values(x as object)) deepFreeze(v);
    }
    return x;
  };
  it("recording Versus You leaves the lifetime store's parsed hand exactly as it was handed over", async () => {
    const d = db();
    const s = engineProcess(d);
    s.noteEntitledViewer(VIEWER);
    s.noteEntitledViewer(U(1));
    for (let h = 1; h <= 3; h++) {
      const rec = handRecordFromRow(shove(h)) as HudHandRecord;
      const deltas = extractHandDeltas(rec);
      const before = structuredClone({ rec, deltas });
      // frozen: any write into the decision inputs would throw (and be counted as an error)
      deepFreeze(rec);
      deepFreeze(deltas);
      expect(s.onAcceptedHand(shove(h), { rec, deltas })).toBeGreaterThan(0);
      expect({ rec, deltas }).toEqual(before);
    }
    await settle();
    expect(s.stats().errors).toBe(0);
    expect(row(s.versusStats(VIEWER, U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 3 });
    expect(row(s.versusStats(U(1), VIEWER, 'nlh'), 'vs.hands')).toMatchObject({ n: 3 });
    s.setArmed(false);
  });
});

describe('opponent HUD samples only the hands accepted for this directed, actually-dealt pair', () => {
  const all = new Set([U(1), U(2), VIEWER]);
  function processFor(observed: FakeTable) {
    const s = new PlayerHudFormatStore({ ...deps(db()), observed: observed.deps });
    s.setArmed(true);
    s.noteEntitledViewer(VIEWER);
    return s;
  }
  const table = U(111);
  const dealtRow = (id: number) => ({ ...shove(id), table_id: table, hand_number: id });
  const observe = (s: PlayerHudFormatStore, id: number) => {
    s.admitObservedHand(VIEWER, table, id);
    s.onAcceptedHand(dealtRow(id), null, all);
  };
  const read = (s: PlayerHudFormatStore) => s.observedProfile(VIEWER, U(1), 'nlh', 'cash');

  it('500 unrelated hands, a non-dealt chair and an unproved historical roster cannot enter the ten-hand sample', async () => {
    const d = new FakeTable();
    const s = processFor(d);
    for (let id = 1; id <= 10; id++) observe(s, id);
    const otherDealt = new Set([U(1), U(2)]);
    for (let id = 11; id <= 510; id++) {
      s.admitObservedHand(VIEWER, table, id);
      s.onAcceptedHand(dealtRow(id), null, otherDealt);
    }
    s.admitObservedHand(VIEWER, table, 511);
    s.onAcceptedHand(dealtRow(511)); // no authoritative participant evidence
    s.admitObservedHand(VIEWER, table, 512);
    s.onAcceptedHand(dealtRow(512), null, new Set([...all, U(99)])); // true participants could not all be resolved
    await settle();
    const p = read(s)!;
    expect(p.hands).toBe(10);
    const seat = observedSeat(p, 'cash', Date.now(), [
      'vpip',
      'pfr',
      'threeBet',
      'af',
      'cbetFlop',
      'wtsd',
    ]);
    expect(seat.hands).toBe(10);
    expect(seat.plate[0]).toMatchObject({
      id: 'vpip',
      n: 10,
      pct: null,
      tone: null,
      trend: null,
      mid: null,
    });
    expect(seat.plate.map((x) => x.id)).toEqual([
      'vpip',
      'pfr',
      'threeBet',
      'af',
      'cbetFlop',
      'wtsd',
    ]);
    const packet: PlayerHudPlayerPacket = {
      v: 1,
      userId: U(1),
      family: 'nlh',
      format: 'cash',
      access: 'vip',
      hands: 0,
      confidence: 0,
      groups: [],
    };
    addObservedDetail(packet, p, Date.parse(String(shove(10).created_at)));
    expect(packet.hands).toBe(10);
    expect(packet.groups.find((g) => g.id === 'versusYou')?.stats[0].n).toBe(10);
    expect(packet.today?.hands).toBe(10);
    expect(
      packet.groups.flatMap((g) => g.stats).every((v) => v.mid === null && v.trend === null)
    ).toBe(true);
    expect(observedFor(p, U(2), U(1), 'nlh', 'cash')).toBe(false);
    expect(observedFor(p, VIEWER, U(1), 'nlh', 'spin')).toBe(false);
    expect(s.observedProfile(VIEWER, U(99), 'nlh', 'cash')).toBeNull();
    expect(s.observedProfile(U(1), VIEWER, 'nlh', 'cash')).toBeNull();
    await s.persist(true);
    const next = processFor(d);
    next.warm([VIEWER, U(1)], 'nlh', 'cash', [VIEWER]);
    await settle();
    expect(read(next)?.c).toEqual(p.c);
    s.setArmed(false);
    next.setArmed(false);
  });

  it('binds access to the specific deal and freezes it before deferred tournament classification', async () => {
    const d = new FakeTable();
    let resolve!: (group: 'tournament') => void;
    const s = new PlayerHudFormatStore({
      ...deps(db()),
      observed: d.deps,
      tournamentGroup: () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    s.setArmed(true);
    s.noteEntitledViewer(VIEWER);
    const tourney = (id: number) => ({ ...dealtRow(id), tournament_id: U(222) });
    // One global legacy note cannot enroll either table or the next hand in the new sample.
    s.admitObservedHand(VIEWER, U(77), 1);
    s.onAcceptedHand(tourney(1), null, all);
    s.admitObservedHand(VIEWER, table, 1); // accepted already, must never count retrospectively
    s.admitObservedHand(VIEWER, table, 2);
    s.onAcceptedHand(tourney(2), null, all);
    s.onAcceptedHand(tourney(3), null, all);
    s.admitObservedHand(VIEWER, table, 4);
    s.admitObservedHand(VIEWER, table, 4, false); // explicit denial while the hand is active
    s.admitObservedHand(VIEWER, table, 4); // a previously outstanding successful request
    s.onAcceptedHand(tourney(4), null, all);
    s.admitObservedHand(U(2), table, 3);
    resolve('tournament');
    await settle();
    expect(s.observedProfile(VIEWER, U(1), 'nlh', 'tournament')?.hands).toBe(1);
    expect(s.observedProfile(U(2), U(1), 'nlh', 'tournament')).toBeNull();
    // Lightning viewers have different room IDs. The common certified match is the host's current hand UUID.
    s.admitObservedHand(VIEWER, U(77), H(11));
    s.onAcceptedHand(dealtRow(20), null, all, H(12));
    s.onAcceptedHand(dealtRow(21), null, all, H(11));
    await settle();
    expect(read(s)?.hands).toBe(1);
    s.setArmed(false);
  });

  it('accepts distinct late and simultaneous committed IDs inside the exact retained window and preserves raw rates', () => {
    const p = emptyObservedProfile({
      viewer: VIEWER,
      opponent: U(1),
      family: 'nlh',
      format: 'cash',
    });
    const counts = new Map<string, [number, number]>([['s:pf.vpip', [1, 1]]]);
    const base = 1_800_000_000_000;
    for (let i = 1; i <= 132; i++)
      expect(applyObservedCounts(p, H(i), base + 10 * i, { common: counts })).toBe(true);
    expect(applyObservedCounts(p, H(9), base + 90, { common: counts })).toBe(false);
    expect(applyObservedCounts(p, H(1), base + 10, { common: counts })).toBe(false);
    expect(applyObservedCounts(p, H(200), base + 95, { common: counts })).toBe(true);
    expect(applyObservedCounts(p, H(201), base + 95, { common: counts })).toBe(true);
    const colliding = '40000000-0000-4000-8000-000000000201';
    expect(applyObservedCounts(p, colliding, base + 95, { common: counts })).toBe(true);
    expect(validObservedProfile(p)).toBe(true);
    expect(p.hands).toBe(135);
    expect(p.receipts).toHaveLength(128);
    expect(observedSeat(p, 'cash', base, ['vpip']).plate[0]).toMatchObject({
      id: 'vpip',
      pct: 100,
      n: 135,
    });
  });

  it('checkpoints a batch in five seconds and a graceful stop waits for an in-flight observation write', async () => {
    const d = new FakeTable(),
      s = processFor(d);
    const upsert = d.deps.upsert;
    let done!: () => void;
    d.deps.upsert = async (rows) => {
      await new Promise<void>((r) => {
        done = r;
      });
      return upsert(rows);
    };
    observe(s, 1);
    observe(s, 2);
    await settle();
    expect(d.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_OBSERVATION_FLUSH_MS);
    expect(typeof done).toBe('function');
    observe(s, 3);
    const exit = s.flushForExit();
    d.deps.upsert = upsert;
    done();
    await exit;
    expect([...d.rows.values()].map((r) => (r.profile as { hands: number }).hands)).toEqual([3, 3]);
    expect(d.writes).toHaveLength(2);
    s.setArmed(false);
  });

  it('reads only this pair for format-only families and keeps the current Chicago day separate from earlier shared deals', async () => {
    const s = processFor(new FakeTable());
    const first = Date.UTC(2026, 11, 8, 5, 59, 0);
    const later = Date.UTC(2026, 11, 8, 6, 1, 0);
    for (const [id, at] of [
      [1, first],
      [2, later],
      [3, later + 1000],
    ]) {
      s.admitObservedHand(VIEWER, table, id);
      const row = {
        ...dealtRow(id),
        game_variant: 'plo6',
        created_at: new Date(at).toISOString(),
        ended_at: new Date(at).toISOString(),
      };
      s.onAcceptedHand(row, null, all);
    }
    await settle();
    const p = s.observedProfile(VIEWER, U(1), 'plo6', 'cash')!;
    expect(p.hands).toBe(3);
    const popup: PlayerHudPlayerPacket = {
      v: 1,
      userId: U(1),
      family: 'plo6',
      format: 'cash',
      access: 'vip',
      hands: 0,
      confidence: 0,
      groups: [],
    };
    addObservedDetail(popup, p, later);
    expect(popup.today?.hands).toBe(2);
    expect(
      Object.keys(p.c)
        .filter((k) => k.startsWith('d:'))
        .every((k) => k.includes('2026-12-08'))
    ).toBe(true);
    s.setArmed(false);
  });

  it('reloads a cold or overlapping pair by replaying individual unique hands, including an unknown write outcome', async () => {
    const d = new FakeTable();
    const a = processFor(d),
      b = processFor(d);
    observe(a, 1);
    observe(a, 2);
    observe(b, 2);
    observe(b, 3);
    await settle();
    await a.persist(true);
    await b.persist(true);
    expect(read(b)?.hands).toBe(3);
    expect(read(b)?.c['s:pf.vpip']).toEqual([3, 3]);
    const cold = processFor(d);
    observe(cold, 3);
    observe(cold, 4);
    await settle();
    expect(read(cold)?.hands).toBe(4);
    const original = d.deps.upsert;
    let fail = true;
    d.deps.upsert = async (rows) => {
      const refused = await original(rows);
      if (fail) {
        fail = false;
        throw new Error('lost save acknowledgment');
      }
      return refused;
    };
    await cold.persist(true);
    observe(cold, 5);
    await cold.persist(true);
    expect(read(cold)?.hands).toBe(5);
    expect(read(cold)?.c['s:pf.vpip']).toEqual([5, 5]);
    const rows = d.rows.get('nlh|cash|' + VIEWER + '|' + U(1))?.profile as { hands: number };
    expect(rows.hands).toBe(5);
    for (const s of [a, b, cold]) s.setArmed(false);
  });
});
