/**
 * THE FORMAT AND VERSUS STORE (lane FORMAT-VERSUS, 2026-12-03): off it does nothing; on it counts each accepted hand
 * once in memory, never writes per hand, saves in batches on a timer, loads on a seat warm or a first hand, and with
 * more than one writer neither loses nor doubles a hand. FakeDb mirrors the compare-and-swap of
 * supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HUD_DB_TIMEOUT_MS,
  HUD_PERSIST_BATCH,
  HUD_PERSIST_MERGE_ROUNDS,
  HUD_PERSIST_MS,
  HUD_REFRESH_MS,
  HUD_RETRY_MS,
} from '../OpponentHudStore.js';
import { fixtureRow, T, U, type FixtureHand } from './PlayerHudFormatFixtures.js';
import { playerHudFormatOf } from './PlayerHudTable.js';
import { setPlayerHudOptionForTest } from './PlayerHudOption.js';
import {
  PLAYER_HUD_DB_TIMEOUT_MS,
  PLAYER_HUD_GROUP_RETRY_MAX_MS,
  PLAYER_HUD_PENDING_PER_TOURNAMENT,
  PLAYER_HUD_PERSIST_BATCH,
  PLAYER_HUD_PERSIST_PARALLEL,
  PLAYER_HUD_PERSIST_MERGE_ROUNDS,
  PLAYER_HUD_PERSIST_MS,
  PLAYER_HUD_REFRESH_MS,
  PLAYER_HUD_RETRY_MS,
  PLAYER_HUD_SCHEMA_MISSING,
  PLAYER_HUD_VIEWER_TTL_MS,
  PlayerHudFormatStore,
  formatSeatStats,
  persistPlayerHudBeforeExit,
  playerHudGroupForTournamentRow,
  playerHudOnAcceptedHand,
  playerHudRecorderArmed,
  notePlayerHudEntitledViewer,
  setPlayerHudFormatStoreForTest,
  supabasePlayerHudDeps,
  versusStats,
  warmPlayerHudSeats,
  type PlayerHudFormatStoreDeps,
  type PlayerHudSaveRow,
  type PlayerHudStoredRow,
  type PlayerHudTournamentGroup,
} from './PlayerHudFormatStore.js';

/** One stored table with the migration's compare-and-swap. */
class FakeTable {
  rows = new Map<string, { rev: number; profile: unknown }>();
  reads: string[][] = [];
  writes: PlayerHudSaveRow[][] = [];
  /** 'fail': the next save throws and writes nothing; 'landed': it writes, then throws (outcome unknown) */
  nextSave: 'ok' | 'fail' | 'landed' = 'ok';
  readFails = false;
  /** when set, reads wait for this promise */
  gate: Promise<void> | null = null;
  deps = {
    read: async (keys: string[]): Promise<PlayerHudStoredRow[]> => {
      this.reads.push([...keys]);
      if (this.gate) await this.gate;
      if (this.readFails) throw new Error('player hud read failed');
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
      const mode = this.nextSave;
      this.nextSave = 'ok';
      if (mode === 'fail') throw new Error('player hud upsert failed');
      const refused: string[] = [];
      for (const r of rows) {
        const cur = this.rows.get(r.k);
        if (cur ? cur.rev === r.base_rev : r.base_rev === 0)
          this.rows.set(r.k, { rev: r.base_rev + 1, profile: structuredClone(r.profile) });
        else refused.push(r.k);
      }
      if (mode === 'landed') throw new Error('timeout after commit');
      return refused;
    },
  };
  profile(k: string) {
    return this.rows.get(k)?.profile as {
      hands: number;
      c: Record<string, [number, number]>;
      ids: string[];
      sv?: string[];
    };
  }
}

interface World {
  format: FakeTable;
  versus: FakeTable;
  groups: Map<string, PlayerHudTournamentGroup | null>;
  groupReads: string[];
  peeks: Map<string, PlayerHudTournamentGroup>;
}
const world = (): World => ({
  format: new FakeTable(),
  versus: new FakeTable(),
  groups: new Map(),
  groupReads: [],
  peeks: new Map(),
});
let tokens = 0;
const depsOf = (
  w: World,
  extra: Partial<PlayerHudFormatStoreDeps> = {}
): PlayerHudFormatStoreDeps => ({
  format: w.format.deps,
  versus: w.versus.deps,
  peekTournamentGroup: (id) => w.peeks.get(id) ?? null,
  tournamentGroup: async (id) => {
    w.groupReads.push(id);
    return w.groups.get(id) ?? null;
  },
  now: () => Date.now(),
  token: () => `tok-${++tokens}`,
  ...extra,
});
const armed = (w: World, extra: Partial<PlayerHudFormatStoreDeps> = {}) => {
  const s = new PlayerHudFormatStore(depsOf(w, extra));
  s.setArmed(true);
  return s;
};
/** let every started read and save settle */
const settle = () => vi.advanceTimersByTimeAsync(0);

// three-handed 50/100: the button shoves 8bb, the small blind folds, the big blind calls
const shove = (
  id: number,
  tournament: number | null = null,
  seats: [number, number, number] = [1, 2, 3]
): FixtureHand => ({
  id,
  tournament,
  button: seats[0],
  stacks: { [seats[0]]: 800, [seats[1]]: 2000, [seats[2]]: 1500 },
  acts: [
    [seats[1], 'sb', 50],
    [seats[2], 'bb', 100],
    [seats[0], 'all_in'],
    [seats[1], 'fold'],
    [seats[2], 'call', 700],
  ],
  board: ['2c', '7d', '9h', 'Ks', '3c'],
  showdown: [seats[0], seats[2]],
  winners: [seats[2]],
});
/** the repository root's server/ folder, from this file */
const SERVER_SRC_FOR_SQL = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fk = (format: string, n: number) => `nlh|${format}|${U(n)}`;
const vk = (viewer: number, opponent: number) => `nlh|${U(viewer)}|${U(opponent)}`;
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

describe('the timing constants mirror the lifetime store', () => {
  it('are the same numbers; the save batch is its own (100 rows, 4 calls at a time)', () => {
    expect(PLAYER_HUD_PERSIST_MS).toBe(HUD_PERSIST_MS);
    // lane ENGINE-FIX (review M2, M3): a fleet-sized unsaved set must fit the graceful stop's deadline, so this
    // store saves 400 rows a round trip where the lifetime store saves 25
    expect([PLAYER_HUD_PERSIST_BATCH, PLAYER_HUD_PERSIST_PARALLEL, HUD_PERSIST_BATCH]).toEqual([
      100, 4, 25,
    ]);
    expect(PLAYER_HUD_PERSIST_MERGE_ROUNDS).toBe(HUD_PERSIST_MERGE_ROUNDS);
    expect(PLAYER_HUD_REFRESH_MS).toBe(HUD_REFRESH_MS);
    expect(PLAYER_HUD_DB_TIMEOUT_MS).toBe(HUD_DB_TIMEOUT_MS);
    expect(PLAYER_HUD_RETRY_MS).toBe(HUD_RETRY_MS);
  });
});

describe('option off', () => {
  it('the store reads, counts, writes and schedules nothing', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w));
    expect(vi.getTimerCount()).toBe(0);
    expect(s.onAcceptedHand(fixtureRow(shove(1)))).toBe(0);
    s.warm([U(1), U(2)], 'nlh', 'cash', [U(1)]);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS * 3);
    await s.persist();
    expect(w.format.reads).toEqual([]);
    expect(w.format.writes).toEqual([]);
    expect(w.versus.reads).toEqual([]);
    expect(w.groupReads).toEqual([]);
    expect(s.formatSeatStats(U(1), 'nlh', 'cash')).toBeNull();
    expect(s.stats().hands).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('the call site function does no work: it never touches the row it is handed', () => {
    const w = world();
    setPlayerHudFormatStoreForTest(new PlayerHudFormatStore(depsOf(w)));
    setPlayerHudOptionForTest(false);
    expect(playerHudRecorderArmed()).toBe(false);
    let touched = 0;
    const trap = new Proxy(
      {},
      {
        get: () => (touched += 1),
        ownKeys: () => {
          touched += 1;
          return [];
        },
        has: () => (touched += 1) > 0,
        getOwnPropertyDescriptor: () => {
          touched += 1;
          return undefined;
        },
      }
    );
    playerHudOnAcceptedHand(trap, 'not-read', 'not-read');
    expect(touched).toBe(0);
    warmPlayerHudSeats([U(1)], 'nlh', 'cash', [U(1)]);
    expect(formatSeatStats(U(1), 'nlh', 'cash')).toBeNull();
    expect(versusStats(U(1), U(2), 'nlh')).toBeNull();
    expect(w.format.reads).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('the call site function never throws, armed or not', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w));
    setPlayerHudFormatStoreForTest(s);
    setPlayerHudOptionForTest(true);
    expect(playerHudRecorderArmed()).toBe(true);
    expect(s.armed()).toBe(true);
    const bad = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error('boom');
        },
      }
    );
    expect(() => playerHudOnAcceptedHand(bad, 'x', 'y')).not.toThrow();
    expect(() => playerHudOnAcceptedHand(null as unknown as object, 'x', 'y')).not.toThrow();
    vi.spyOn(s, 'onAcceptedHand').mockImplementation(() => {
      throw new Error('store broke');
    });
    expect(() => playerHudOnAcceptedHand({}, 'x', 'y')).not.toThrow();
    setPlayerHudOptionForTest(false);
    expect(playerHudRecorderArmed()).toBe(false);
    expect(s.armed()).toBe(false);
    await settle();
  });
});

describe('counting accepted hands', () => {
  it('counts a cash hand once into each dealt player, with no write per hand', async () => {
    const w = world();
    const s = armed(w);
    const r = fixtureRow(shove(1));
    expect(s.onAcceptedHand(r)).toBe(3);
    // not loaded yet: a reader gets nothing rather than a partial profile
    expect(s.formatSeatStats(U(1), 'nlh', 'cash')).toBeNull();
    await settle();
    // one read for the hand's three players, no write
    expect(w.format.reads).toEqual([[fk('cash', 1), fk('cash', 2), fk('cash', 3)]]);
    expect(w.format.writes).toEqual([]);
    expect(row(s.formatSeatStats(U(1), 'nlh', 'cash'), 'vpip')).toMatchObject({ n: 1, hits: 1 });
    expect(row(s.formatSeatStats(U(2), 'nlh', 'cash'), 'threeBet')).toMatchObject({
      n: 1,
      hits: 0,
    });
    expect(s.formatSeatStats(U(1), 'nlh', 'cash')).toHaveLength(4);
    // the same hand again (a retry): nothing changes
    expect(s.onAcceptedHand(r)).toBe(0);
    expect(row(s.formatSeatStats(U(1), 'nlh', 'cash'), 'vpip')).toMatchObject({ n: 1, hits: 1 });
    // fifty more hands: still not one write
    for (let i = 2; i <= 51; i++) s.onAcceptedHand(fixtureRow(shove(i)));
    await settle();
    expect(w.format.writes).toEqual([]);
    expect(w.format.reads).toHaveLength(1);
    expect(row(s.formatSeatStats(U(3), 'nlh', 'cash'), 'vpip')).toMatchObject({ n: 51, hits: 51 });
    expect(s.formatProfile(U(3), 'nlh', 'cash')?.hands).toBe(51);
  });
  it('a row the public record refuses is counted nowhere', () => {
    const w = world();
    const s = armed(w);
    expect(s.onAcceptedHand({ ...fixtureRow(shove(1)), game_variant: 'ofc' })).toBe(0);
    expect(s.onAcceptedHand(null)).toBe(0);
    expect(s.stats().refusedRows).toBe(2);
    expect(w.format.reads).toEqual([]);
  });
  it('the contract formats read the group profile', async () => {
    const w = world();
    w.peeks.set(T(1), 'tournament');
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1, 1)));
    await settle();
    for (const f of ['tournament', 'sng', 'satellite'] as const)
      expect(row(s.formatSeatStats(U(1), 'nlh', f), 'openShove.b10')).toMatchObject({
        n: 1,
        hits: 1,
      });
    expect(s.formatSeatStats(U(1), 'nlh', 'cash')).toBeNull();
    expect(s.formatSeatStats(U(1), 'nlh', 'spin')).toBeNull();
  });
});

describe('format grouping', () => {
  it('cash, tournament and spin hands land in three different profiles', async () => {
    const w = world();
    w.peeks.set(T(1), 'tournament');
    w.peeks.set(T(2), 'spin');
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    s.onAcceptedHand(fixtureRow(shove(2, 1)));
    s.onAcceptedHand(fixtureRow(shove(3, 2)));
    s.onAcceptedHand(fixtureRow(shove(4, 2)));
    await settle();
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(1);
    expect(s.formatProfile(U(1), 'nlh', 'tournament')?.hands).toBe(1);
    expect(s.formatProfile(U(1), 'nlh', 'spin')?.hands).toBe(2);
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.c).toEqual({ vpip: [1, 1], pfr: [1, 1] });
    expect(s.formatProfile(U(1), 'nlh', 'tournament')?.c['openShove@b10']).toEqual([1, 1]);
    expect(s.formatProfile(U(1), 'nlh', 'spin')?.c['openShove@b10#3h']).toEqual([2, 2]);
    expect(row(s.formatSeatStats(U(1), 'nlh', 'spin', '3h'), 'openShove')).toMatchObject({
      n: 2,
      hits: 2,
    });
    expect(row(s.formatSeatStats(U(1), 'nlh', 'spin', 'hu'), 'openShove')).toMatchObject({
      n: 0,
      hits: 0,
    });
    expect(w.groupReads).toEqual([]);
  });
  it('a tournament whose format is not cached is read once and its hands wait for the answer', async () => {
    const w = world();
    w.groups.set(T(5), 'spin');
    const s = armed(w);
    expect(s.onAcceptedHand(fixtureRow(shove(1, 5)))).toBe(0);
    expect(s.onAcceptedHand(fixtureRow(shove(2, 5)))).toBe(0);
    expect(s.stats().pendingHands).toBe(2);
    await settle();
    expect(w.groupReads).toEqual([T(5)]);
    expect(s.stats().pendingHands).toBe(0);
    await settle();
    expect(s.formatProfile(U(1), 'nlh', 'spin')?.hands).toBe(2);
    // known from now on: counted at once, no further read
    expect(s.onAcceptedHand(fixtureRow(shove(3, 5)))).toBe(3);
    expect(w.groupReads).toEqual([T(5)]);
  });
  it('a format that cannot be told counts nothing, waits bounded and asks again only after the pause', async () => {
    const w = world();
    const s = armed(w);
    for (let i = 1; i <= PLAYER_HUD_PENDING_PER_TOURNAMENT + 5; i++)
      s.onAcceptedHand(fixtureRow(shove(i, 6)));
    await settle();
    expect(w.groupReads).toEqual([T(6)]);
    expect(s.stats().pendingHands).toBe(PLAYER_HUD_PENDING_PER_TOURNAMENT);
    expect(s.stats().pendingDropped).toBe(5);
    expect(s.stats().groupFailed).toBe(1);
    expect(w.format.reads).toEqual([]);
    // the format becomes readable: the next hand after the pause resolves it and the waiting hands are counted
    w.groups.set(T(6), 'tournament');
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_RETRY_MS);
    s.onAcceptedHand(fixtureRow(shove(1, 6)));
    await settle();
    await settle();
    expect(w.groupReads).toEqual([T(6), T(6)]);
    expect(s.formatProfile(U(1), 'nlh', 'tournament')?.hands).toBe(
      PLAYER_HUD_PENDING_PER_TOURNAMENT
    );
  });
  it('REVIEW M6: a format that stays unreadable is asked for with a doubling pause, never every 15 s for the life of an event', async () => {
    const w = world();
    const s = armed(w);
    expect(PLAYER_HUD_GROUP_RETRY_MAX_MS).toBe(10 * 60_000);
    // a six-hour event, a hand every 20 seconds, and a format that can never be told
    let id = 0;
    for (let t = 0; t < 6 * 60 * 60_000; t += 20_000) {
      s.onAcceptedHand(fixtureRow(shove(++id, 7)));
      await vi.advanceTimersByTimeAsync(20_000);
    }
    // 15 s, 30 s, 60 s ... capped at ten minutes: about forty reads in six hours, where it was over 1,000
    expect(w.groupReads.length).toBeGreaterThan(30);
    expect(w.groupReads.length).toBeLessThan(50);
    const gaps = w.groupReads.length;
    // and it still resolves the moment the format can be read: the waiting hands are counted
    w.groups.set(T(7), 'tournament');
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_GROUP_RETRY_MAX_MS);
    s.onAcceptedHand(fixtureRow(shove(++id, 7)));
    await settle();
    await settle();
    expect(w.groupReads.length).toBe(gaps + 1);
    expect(s.formatProfile(U(1), 'nlh', 'tournament')?.hands).toBe(
      PLAYER_HUD_PENDING_PER_TOURNAMENT
    );
    expect(s.stats().pendingHands).toBe(0);
  });
  it("REVIEW M6: ONE classifier. A tournament row is grouped by the read path's own rule, legacy and new contracts included", () => {
    const rows: (Record<string, unknown> | null)[] = [
      { format_contract: 'spin-v1' },
      { format_contract: 'mtt-v1' },
      { format_contract: 'mtt-v2' },
      { format_contract: 'sng-v1' },
      { format_contract: 'seat-first-satellite-v1' },
      // a legacy row with no recorded contract: the old recorder refused these and counted nothing
      { format_contract: null, variant: 'spin' },
      { format_contract: null, tournament_type: 'SPIN' },
      { format_contract: null, variant: 'sng' },
      { format_contract: null, tournament_type: 'SATELLITE' },
      { format_contract: null, variant: 'freezeout', satellite_target_id: T(9) },
      { format_contract: null },
      {},
      // a contract nobody has written yet
      { format_contract: 'mtt-v3' },
      { format_contract: 'bounty-v1', variant: 'pko' },
      // no row at all
      null,
    ];
    for (const row of rows) {
      const format = playerHudFormatOf({ tournament: true, tournamentRow: row });
      // exactly what the handler will read for that table: spin under 'spin', everything else under 'tournament'
      expect(playerHudGroupForTournamentRow(row), JSON.stringify(row)).toBe(
        format === 'spin' ? 'spin' : 'tournament'
      );
    }
    expect(rows.map((r) => playerHudGroupForTournamentRow(r))).toEqual([
      'spin',
      'tournament',
      'tournament',
      'tournament',
      'tournament',
      'spin',
      'spin',
      'tournament',
      'tournament',
      'tournament',
      'tournament',
      'tournament',
      'tournament',
      'tournament',
      'tournament',
    ]);
  });
});

describe('versus pairs and the entitled viewer', () => {
  it('nobody entitled (the default): no pair is created, read or written', async () => {
    const w = world();
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    s.warm([U(1), U(2), U(3)], 'nlh', 'cash', [U(1)]);
    await settle();
    await s.persist();
    expect(w.versus.reads).toEqual([]);
    expect(w.versus.writes).toEqual([]);
    expect(s.versusStats(U(1), U(3), 'nlh')).toBeNull();
    expect(s.stats().versusProfiles).toBe(0);
  });
  it('an entitled viewer gets one pair per opponent; nobody else does', async () => {
    const w = world();
    const s = armed(w);
    s.setEntitled((u) => u === U(3));
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    expect(w.versus.reads).toEqual([[vk(3, 1), vk(3, 2)]]);
    expect(s.stats().versusProfiles).toBe(2);
    expect(s.versusStats(U(1), U(3), 'nlh')).toBeNull();
    const rows = s.versusStats(U(3), U(1), 'nlh');
    expect(row(rows, 'vs.hands')).toMatchObject({ n: 1, hits: 1 });
    expect(row(rows, 'vs.showdownWon')).toMatchObject({ n: 1, hits: 0 });
    expect(row(rows, 'vs.showdownLost')).toMatchObject({ n: 1, hits: 1 });
    expect(row(s.versusStats(U(3), U(2), 'nlh'), 'vs.hands')).toMatchObject({ n: 1, hits: 0 });
    await s.persist();
    expect(w.versus.writes.flat().map((r) => r.k)).toEqual([vk(3, 1), vk(3, 2)]);
  });
  it('a viewer who loses access stops being recorded; what was counted stays', async () => {
    const w = world();
    const s = armed(w);
    let on = true;
    s.setEntitled((u) => on && u === U(3));
    s.onAcceptedHand(fixtureRow(shove(1)));
    on = false;
    s.onAcceptedHand(fixtureRow(shove(2)));
    await settle();
    expect(row(s.versusStats(U(3), U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 1 });
    s.setEntitled(() => {
      throw new Error('entitlement cache down');
    });
    expect(() => s.onAcceptedHand(fixtureRow(shove(3)))).not.toThrow();
    expect(row(s.versusStats(U(3), U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 1 });
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(3);
  });
});

describe('viewers the packet route noted as entitled', () => {
  it('are recorded until the note lapses, and again once noted again', async () => {
    const w = world();
    const s = armed(w);
    s.noteEntitledViewer(U(3));
    s.onAcceptedHand(fixtureRow(shove(1)));
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_VIEWER_TTL_MS - 1);
    s.onAcceptedHand(fixtureRow(shove(2)));
    await vi.advanceTimersByTimeAsync(1);
    s.onAcceptedHand(fixtureRow(shove(3)));
    expect(row(s.versusStats(U(3), U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 2 });
    s.noteEntitledViewer(U(3), 1000);
    s.onAcceptedHand(fixtureRow(shove(4)));
    expect(row(s.versusStats(U(3), U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 3 });
    // nobody else was ever noted
    expect(s.stats().versusProfiles).toBe(2);
  });
  it('a note while the option is off is not kept', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w));
    s.noteEntitledViewer(U(3));
    s.setArmed(true);
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    expect(s.stats().versusProfiles).toBe(0);
  });
});

describe('loading', () => {
  it('a seat warm loads the stored profiles before any hand', async () => {
    const w = world();
    w.format.rows.set(fk('cash', 1), {
      rev: 4,
      profile: {
        v: 1,
        user: U(1),
        family: 'nlh',
        format: 'cash',
        hands: 10,
        wm: 5,
        ids: [],
        c: { vpip: [10, 3], pfr: [10, 2] },
      },
    });
    const s = armed(w);
    s.setEntitled((u) => u === U(2));
    s.warm([U(1), U(2), U(1)], 'nlh', 'cash', [U(2), U(9)]);
    expect(s.formatSeatStats(U(1), 'nlh', 'cash')).toBeNull();
    await settle();
    expect(w.format.reads).toEqual([[fk('cash', 1), fk('cash', 2)]]);
    expect(w.versus.reads).toEqual([[vk(2, 1)]]);
    expect(row(s.formatSeatStats(U(1), 'nlh', 'cash'), 'vpip')).toMatchObject({ n: 10, hits: 3 });
    expect(row(s.formatSeatStats(U(2), 'nlh', 'cash'), 'vpip')).toMatchObject({ n: 0, hits: 0 });
    // warm again: nothing is read twice
    s.warm([U(1), U(2)], 'nlh', 'cash', [U(2)]);
    await settle();
    expect(w.format.reads).toHaveLength(1);
    // a hand on top of the stored profile, saved on the stored revision
    s.onAcceptedHand(fixtureRow(shove(1)));
    expect(row(s.formatSeatStats(U(1), 'nlh', 'cash'), 'vpip')).toMatchObject({ n: 11, hits: 4 });
    await s.persist();
    expect(w.format.rows.get(fk('cash', 1))?.rev).toBe(5);
    expect(w.format.profile(fk('cash', 1)).c.vpip).toEqual([11, 4]);
  });
  it('hands that arrive while a profile loads are added to the stored row when it arrives', async () => {
    const w = world();
    w.format.rows.set(fk('cash', 1), {
      rev: 1,
      profile: {
        v: 1,
        user: U(1),
        family: 'nlh',
        format: 'cash',
        hands: 7,
        wm: 5,
        ids: [],
        c: { vpip: [7, 7], pfr: [7, 0] },
      },
    });
    let open!: () => void;
    w.format.gate = new Promise<void>((r) => (open = r));
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    s.onAcceptedHand(fixtureRow(shove(2)));
    await settle();
    expect(s.formatSeatStats(U(1), 'nlh', 'cash')).toBeNull();
    open();
    w.format.gate = null;
    await settle();
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(9);
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.c).toEqual({ vpip: [9, 9], pfr: [9, 2] });
  });
  it('a failed load keeps counting, serves nothing, retries after the pause and then saves everything', async () => {
    const w = world();
    w.format.readFails = true;
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    expect(s.formatSeatStats(U(1), 'nlh', 'cash')).toBeNull();
    s.onAcceptedHand(fixtureRow(shove(2)));
    await settle();
    expect(w.format.reads).toHaveLength(1);
    await s.persist();
    // a profile that never loaded is never written (it would overwrite a row it has not seen)
    expect(w.format.writes).toEqual([]);
    w.format.readFails = false;
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_RETRY_MS);
    s.onAcceptedHand(fixtureRow(shove(3)));
    await settle();
    expect(w.format.reads).toHaveLength(2);
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(3);
    await s.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(3);
  });
  it('a stored row of another version is not read and is replaced by the next save', async () => {
    const w = world();
    w.format.rows.set(fk('cash', 1), { rev: 9, profile: { v: 99, user: U(1), junk: true } });
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(1);
    await s.persist();
    expect(w.format.rows.get(fk('cash', 1))?.rev).toBe(10);
    expect(w.format.profile(fk('cash', 1)).hands).toBe(1);
  });
  it('the schema not installed: one read says so and nothing is read or written for ten minutes', async () => {
    const w = world();
    const s = armed(w, {
      format: {
        read: async (keys) => {
          w.format.reads.push(keys);
          throw new Error(PLAYER_HUD_SCHEMA_MISSING);
        },
        upsert: w.format.deps.upsert,
      },
    });
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    for (let i = 2; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_RETRY_MS);
      s.onAcceptedHand(fixtureRow(shove(i)));
      await settle();
    }
    await s.persist();
    expect(w.format.reads).toHaveLength(1);
    expect(w.format.writes).toEqual([]);
  });
});

describe('batched persistence on a timer', () => {
  it('saves nothing until the interval, then every changed profile in batches', async () => {
    const w = world();
    const s = armed(w);
    // 210 players across seventy tables
    for (let t = 0; t < 70; t++)
      s.onAcceptedHand(fixtureRow(shove(t + 1, null, [t * 3 + 1, t * 3 + 2, t * 3 + 3])));
    await settle();
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS - 1000);
    expect(w.format.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.format.writes.map((b) => b.length)).toEqual([
      PLAYER_HUD_PERSIST_BATCH,
      PLAYER_HUD_PERSIST_BATCH,
      10,
    ]);
    expect(w.format.rows.size).toBe(210);
    for (const r of w.format.writes.flat()) expect(r.base_rev).toBe(0);
    // no key is in two calls
    expect(new Set(w.format.writes.flat().map((r) => r.k)).size).toBe(210);
    expect(s.stats().formatUnsaved).toBe(0);
    // nothing changed: the next interval writes nothing
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(w.format.writes).toHaveLength(3);
    // one more hand: exactly its three rows, on the stored revision
    s.onAcceptedHand(fixtureRow(shove(100)));
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(w.format.writes).toHaveLength(4);
    expect(w.format.writes[3].map((r) => [r.k, r.base_rev, r.hands])).toEqual([
      [fk('cash', 1), 1, 2],
      [fk('cash', 2), 1, 2],
      [fk('cash', 3), 1, 2],
    ]);
  });
  it('a hand that arrives while a save is in flight stays unsaved until the next one', async () => {
    const w = world();
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    const saving = s.persist();
    s.onAcceptedHand(fixtureRow(shove(2)));
    await saving;
    expect(w.format.profile(fk('cash', 1)).hands).toBe(1);
    expect(s.stats().formatUnsaved).toBe(3);
    await s.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(2);
    expect(w.format.profile(fk('cash', 1)).c.vpip).toEqual([2, 2]);
    expect(s.stats().formatUnsaved).toBe(0);
  });
  it('switching off saves once, stops the timer and drops what it held', async () => {
    const w = world();
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    // the 30-minute save and the short usage timer
    expect(vi.getTimerCount()).toBe(2);
    s.setArmed(false);
    await settle();
    expect(w.format.rows.size).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
    expect(s.stats().formatProfiles).toBe(0);
    expect(s.onAcceptedHand(fixtureRow(shove(2)))).toBe(0);
    // on again: the stored rows are read back
    s.setArmed(true);
    s.onAcceptedHand(fixtureRow(shove(3)));
    await settle();
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(2);
  });
  it('the graceful stop saves what changed', async () => {
    const w = world();
    const s = armed(w);
    setPlayerHudFormatStoreForTest(s);
    setPlayerHudOptionForTest(true);
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    await persistPlayerHudBeforeExit();
    expect(w.format.rows.size).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('more than one writer, and saves with an unknown outcome', () => {
  it('two engine processes holding the same players: every hand counted once in the stored row', async () => {
    const w = world();
    const a = armed(w);
    const b = armed(w);
    a.onAcceptedHand(fixtureRow(shove(1)));
    b.onAcceptedHand(fixtureRow(shove(2)));
    await settle();
    a.onAcceptedHand(fixtureRow(shove(3)));
    b.onAcceptedHand(fixtureRow(shove(4)));
    b.onAcceptedHand(fixtureRow(shove(5)));
    await a.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(2);
    // b built on "no row": refused, merged onto a's row, saved in the same persistence
    await b.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(5);
    expect(w.format.profile(fk('cash', 1)).c).toEqual({ vpip: [5, 5], pfr: [5, 5] });
    expect(w.format.rows.get(fk('cash', 1))?.rev).toBe(2);
    expect(b.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(5);
    expect(b.stats().formatRefused).toBe(3);
    // a learns of b's hands at its next save
    a.onAcceptedHand(fixtureRow(shove(6)));
    await a.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(6);
    expect(a.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(6);
    expect(w.format.profile(fk('cash', 1)).ids).toHaveLength(6);
  });
  it('a clean profile older than the refresh interval is re-read on its next seat warm', async () => {
    const w = world();
    const a = armed(w);
    const b = armed(w);
    a.warm([U(1)], 'nlh', 'cash');
    await settle();
    b.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    await b.persist();
    a.warm([U(1)], 'nlh', 'cash');
    await settle();
    expect(a.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(0);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_REFRESH_MS + 1);
    a.warm([U(1)], 'nlh', 'cash');
    await settle();
    expect(a.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(1);
  });
  it('a save that failed and wrote nothing is sent again whole', async () => {
    const w = world();
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    w.format.nextSave = 'fail';
    await s.persist();
    expect(w.format.rows.size).toBe(0);
    expect(s.stats().formatUnsaved).toBe(3);
    s.onAcceptedHand(fixtureRow(shove(2)));
    await s.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(2);
    expect(w.format.profile(fk('cash', 1)).c.vpip).toEqual([2, 2]);
    expect(s.stats().formatUnsaved).toBe(0);
  });
  it('a save that landed but answered with an error is not counted twice', async () => {
    const w = world();
    const s = armed(w);
    s.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    w.format.nextSave = 'landed';
    await s.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(1);
    expect(s.stats().formatUnsaved).toBe(3);
    s.onAcceptedHand(fixtureRow(shove(2)));
    await s.persist();
    // refused on the old revision, then the stored row's token says the first save landed
    expect(w.format.profile(fk('cash', 1)).hands).toBe(2);
    expect(w.format.profile(fk('cash', 1)).c).toEqual({ vpip: [2, 2], pfr: [2, 2] });
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(2);
    expect(w.format.rows.get(fk('cash', 1))?.rev).toBe(2);
    expect(s.stats().formatUnsaved).toBe(0);
    // and with nothing new after a landed-unknown save, the next save writes nothing more
    w.format.nextSave = 'landed';
    s.onAcceptedHand(fixtureRow(shove(3)));
    await s.persist();
    await s.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(3);
    expect(w.format.rows.get(fk('cash', 1))?.rev).toBe(3);
    expect(s.stats().formatUnsaved).toBe(0);
  });
  it('an unknown-outcome save that landed, then another process wrote on top: still once', async () => {
    const w = world();
    const a = armed(w);
    const b = armed(w);
    a.onAcceptedHand(fixtureRow(shove(1)));
    await settle();
    w.format.nextSave = 'landed';
    await a.persist();
    b.onAcceptedHand(fixtureRow(shove(2)));
    await settle();
    await b.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(2);
    a.onAcceptedHand(fixtureRow(shove(3)));
    await a.persist();
    expect(w.format.profile(fk('cash', 1)).hands).toBe(3);
    expect(w.format.profile(fk('cash', 1)).c.vpip).toEqual([3, 3]);
    expect(a.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(3);
  });
});

describe('bounded memory', () => {
  it('evicts the least recently used saved profiles past the ceiling, never an unsaved one', async () => {
    const w = world();
    const s = armed(w, { cacheMax: { format: 6 } });
    s.onAcceptedHand(fixtureRow(shove(1, null, [1, 2, 3])));
    s.onAcceptedHand(fixtureRow(shove(2, null, [4, 5, 6])));
    await settle();
    s.onAcceptedHand(fixtureRow(shove(3, null, [7, 8, 9])));
    // nine held, all unsaved: none is dropped. Past the ceiling by a quarter, so an early save was asked for
    expect(s.stats().formatProfiles).toBe(9);
    expect(s.stats().earlySaves).toBe(1);
    await settle();
    await s.persist();
    expect(w.format.rows.size).toBe(9);
    expect(s.stats().formatProfiles).toBe(6);
    expect(s.formatProfile(U(1), 'nlh', 'cash')).toBeNull();
    expect(s.formatProfile(U(9), 'nlh', 'cash')?.hands).toBe(1);
    // an evicted player is read back from his stored row when he is seen again
    s.onAcceptedHand(fixtureRow(shove(4, null, [1, 2, 3])));
    await settle();
    expect(s.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(2);
    expect(s.stats().formatDropped).toBe(0);
  });
});

describe('the production dependencies', () => {
  it('call the four functions and read a tournament format with maybeSingle', async () => {
    const calls: unknown[] = [];
    const client = {
      rpc: (name: string, args: unknown) => ({
        abortSignal: async () => {
          calls.push([name, args]);
          return {
            data: name.endsWith('_upsert') ? ['k1'] : [{ k: 'k1', rev: 2, profile: {} }],
            error: null,
          };
        },
      }),
      from: (table: string) => ({
        select: (columns: string) => ({
          eq: (column: string, value: string) => ({
            abortSignal: () => ({
              maybeSingle: async () => {
                calls.push([table, columns, column, value]);
                return { data: { format_contract: null, variant: 'spin' }, error: null };
              },
            }),
          }),
        }),
      }),
    };
    const deps = supabasePlayerHudDeps(client);
    const signal = new AbortController().signal;
    expect(await deps.format.read(['k1'], signal)).toEqual([{ k: 'k1', rev: 2, profile: {} }]);
    expect(await deps.versus.read(['k2'], signal)).toHaveLength(1);
    const save = { k: 'k1', base_rev: 0, hands: 0, wm_ms: 0, profile: {} };
    expect(await deps.format.upsert([save], signal)).toEqual(['k1']);
    expect(await deps.versus.upsert([save], signal)).toEqual(['k1']);
    // a legacy row with no recorded contract is classified by its variant, as the read path classifies it
    expect(await deps.tournamentGroup!(T(1), signal)).toBe('spin');
    expect(calls).toEqual([
      ['fn_player_hud_format_profiles_read', { p_keys: ['k1'] }],
      ['fn_player_hud_versus_profiles_read', { p_keys: ['k2'] }],
      ['fn_player_hud_format_profiles_upsert', { p_rows: [save] }],
      ['fn_player_hud_versus_profiles_upsert', { p_rows: [save] }],
      ['tournaments', 'format_contract, variant, tournament_type, satellite_target_id', 'id', T(1)],
    ]);
    // the sync point's reader is the lifetime store's own hands page, and a save failure has somewhere to go
    expect(typeof deps.handsPage).toBe('function');
    expect(typeof deps.alert).toBe('function');
  });
  it('name a missing schema, and never hand back an error as data', async () => {
    const failing = (error: { code?: string; message?: string }) => ({
      rpc: () => ({ abortSignal: async () => ({ data: null, error }) }),
      from: () => ({
        select: () => ({
          eq: () => ({ abortSignal: () => ({ maybeSingle: async () => ({ data: null, error }) }) }),
        }),
      }),
    });
    const signal = new AbortController().signal;
    await expect(
      supabasePlayerHudDeps(failing({ code: 'PGRST202' })).format.read(['k'], signal)
    ).rejects.toThrow(PLAYER_HUD_SCHEMA_MISSING);
    const other = supabasePlayerHudDeps(failing({ code: '57014', message: 'canceling statement' }));
    await expect(other.format.read(['k'], signal)).rejects.toThrow('player hud read failed');
    await expect(other.versus.upsert([], signal)).rejects.toThrow('player hud upsert failed');
    await expect(other.tournamentGroup!(T(1), signal)).rejects.toThrow();
  });
  it('the module functions read through the armed store and the entitled predicate', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w));
    setPlayerHudFormatStoreForTest(s);
    setPlayerHudOptionForTest(true);
    notePlayerHudEntitledViewer(U(3));
    const r = fixtureRow(shove(1));
    const { id, created_at, ...rest } = r;
    playerHudOnAcceptedHand(rest, id as string, created_at as string);
    warmPlayerHudSeats([U(1), U(2), U(3)], 'nlh', 'cash', [U(3)]);
    await settle();
    expect(row(formatSeatStats(U(1), 'nlh', 'cash'), 'vpip')).toMatchObject({ n: 1, hits: 1 });
    expect(row(versusStats(U(3), U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 1, hits: 1 });
    expect(versusStats(U(1), U(3), 'nlh')).toBeNull();
  });
});

describe('Versus You growth (wave 3): one upserted row per (family, viewer, opponent), never appended', () => {
  it('many hands and many saves of the same pairs keep exactly one stored row each, written over its own revision', async () => {
    const w = world();
    const s = armed(w);
    s.setEntitled((u) => u === U(3));
    const seen = new Map<string, number>();
    for (let round = 0; round < 6; round++) {
      for (let h = 0; h < 5; h++) s.onAcceptedHand(fixtureRow(shove(1 + round * 5 + h)));
      await settle();
      await s.persist();
      // the table holds one row per pair, however many hands and saves there have been
      expect([...w.versus.rows.keys()].sort()).toEqual([vk(3, 1), vk(3, 2)]);
      const last = w.versus.writes[w.versus.writes.length - 1];
      // one row per pair in a save, each keyed family|viewer|opponent, each written over the revision it read
      expect(new Set(last.map((r) => r.k)).size).toBe(last.length);
      for (const r of last) {
        expect(r.k).toMatch(/^nlh\|[^|]+\|[^|]+$/);
        expect(r.base_rev).toBe(seen.get(r.k) ?? 0);
        seen.set(r.k, r.base_rev + 1);
      }
    }
    expect(row(s.versusStats(U(3), U(1), 'nlh'), 'vs.hands')).toMatchObject({ n: 30 });
    expect(w.versus.rows.get(vk(3, 1))!.rev).toBe(6);
  });

  it('the database keeps it that way: one primary key per pair, an update in place, an insert only for a new pair', () => {
    const sql = readFileSync(
      join(
        SERVER_SRC_FOR_SQL,
        '..',
        'supabase',
        'migrations',
        '20261203195942_player_hud_format_and_versus_profiles.sql'
      ),
      'utf8'
    );
    const table = sql.slice(
      sql.indexOf('CREATE TABLE IF NOT EXISTS public.player_hud_versus_profiles')
    );
    // the CREATE TABLE statement itself: up to its closing parenthesis
    const tableDef = table.slice(0, table.indexOf('\n);'));
    expect(tableDef).toMatch(/k text PRIMARY KEY/);
    expect(tableDef).toMatch(
      /CHECK \(k = family \|\| '\|' \|\| viewer_id \|\| '\|' \|\| opponent_id\)/
    );
    const fnStart = sql.indexOf(
      'CREATE OR REPLACE FUNCTION public.fn_player_hud_versus_profiles_upsert'
    );
    const fn = sql.slice(fnStart, sql.indexOf('END $f$;', fnStart));
    expect(fn).toMatch(
      /UPDATE public\.player_hud_versus_profiles AS t SET[\s\S]*WHERE t\.k = v_k AND t\.rev = v_base/
    );
    expect(fn).toMatch(
      /INSERT INTO public\.player_hud_versus_profiles[\s\S]*ON CONFLICT ON CONSTRAINT player_hud_versus_profiles_pkey DO NOTHING/
    );
    // no later migration redefines the upsert or loosens the key
    const migrations = join(SERVER_SRC_FOR_SQL, '..', 'supabase', 'migrations');
    for (const f of readdirSync(migrations).filter(
      (n) => n.slice(0, 14) > '20261203195942' && n.endsWith('.sql')
    )) {
      const body = readFileSync(join(migrations, f), 'utf8');
      expect(body, f).not.toMatch(/FUNCTION public\.fn_player_hud_versus_profiles_upsert/);
      expect(body, f).not.toMatch(/ALTER TABLE public\.player_hud_versus_profiles/);
    }
  });
});
