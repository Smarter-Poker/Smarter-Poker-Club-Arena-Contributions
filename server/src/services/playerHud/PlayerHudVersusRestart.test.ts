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
import { fixtureRow, U } from './PlayerHudFormatFixtures.js';
import { setPlayerHudOptionForTest } from './PlayerHudOption.js';
import {
  PLAYER_HUD_PERSIST_MS,
  PlayerHudFormatStore,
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
