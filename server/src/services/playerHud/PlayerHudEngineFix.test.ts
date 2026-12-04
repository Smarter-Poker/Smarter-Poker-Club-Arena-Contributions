/**
 * THE SMARTER HUD, lane ENGINE-FIX (2026-12-03): the recorder-side causes named by the engine review, each pinned.
 *
 *  - review M8: the hand is parsed once (the lifetime store's record is taken), eviction happens when a key is
 *    inserted and never deletes unsaved work or the key being inserted;
 *  - review M2, M3: at the graceful stop the usage and trial counts are saved FIRST, the profiles in parallel
 *    batches inside the deadline; a restart is caught up from the platform's own hand record (the sync point);
 *  - a save that keeps failing raises the alert, and the first clean save resolves it;
 *  - the rollout (0 off, 1 beta list only, 2 every entitled seated player) decides what the recorder does;
 *  - the trial and the usage count are metered where a hand is accepted.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OpponentHudStore,
  opponentHudOnAcceptedHand,
  setOpponentHudStoreForTest,
} from '../OpponentHudStore.js';
import {
  PLAYER_HUD_ROLLOUT_SETTING,
  PLAYER_HUD_BETA_SESSION_MS,
  PLAYER_HUD_ROLLOUT_BETA,
  notePlayerHudBetaServed,
  playerHudRollout,
  playerHudRolloutFrom,
  playerHudRecording,
  setPlayerHudRolloutForTest,
} from './PlayerHudRollout.js';
import { PlayerHudEntitlement } from './PlayerHudEntitlement.js';
import { fixtureRow, H, T, U, type FixtureHand } from './PlayerHudFormatFixtures.js';
import {
  PLAYER_HUD_CATCHUP_ATTEMPTS,
  PLAYER_HUD_CATCHUP_MAX_MS,
  PLAYER_HUD_EVICT_SCAN,
  PLAYER_HUD_PERSIST_BATCH,
  PLAYER_HUD_PERSIST_MS,
  PLAYER_HUD_PERSIST_PARALLEL,
  PLAYER_HUD_SAVE_ALERT_AFTER,
  PLAYER_HUD_SYNC_KEY,
  PLAYER_HUD_SYNC_STALE_MS,
  PlayerHudFormatStore,
  persistPlayerHudBeforeExit,
  playerHudAlsoPersist,
  playerHudOnAcceptedHand,
  playerHudRecorderArmed,
  setPlayerHudFormatStoreForTest,
  setPlayerHudHandListener,
  setPlayerHudLifetimeArmForTest,
  type PlayerHudFormatStoreDeps,
  type PlayerHudSaveRow,
  type PlayerHudStoredRow,
} from './PlayerHudFormatStore.js';
import { PLAYER_HUD_USAGE_FLUSH_MS } from './PlayerHudUsageMeter.js';
import { emptyHudProfile } from '../../engine/opponentHud/OpponentHudProfile.js';
import { PLAYER_HUD_STAT_SPECS } from './PlayerHudBuilder.js';
import { buildPlayerHudFormatGroups, buildPlayerHudFormatSeat } from './PlayerHudFormatBuilder.js';
import {
  emptyPlayerHudFormatProfile,
  playerHudFormatCountRows,
  playerHudFormatCounterKeys,
} from './PlayerHudFormatProfile.js';
import {
  PLAYER_HUD_VERSUS_KEYS,
  emptyPlayerHudVersusProfile,
  playerHudVersusCountRows,
} from './PlayerHudVersusProfile.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..', '..');
const T0 = 1_800_000_000_000;

/** One stored table with the migration's compare-and-swap; `delayMs` makes every save take that long. */
class FakeTable {
  rows = new Map<string, { rev: number; profile: unknown }>();
  reads: string[][] = [];
  writes: PlayerHudSaveRow[][] = [];
  delayMs = 0;
  failing = false;
  inFlight = 0;
  maxInFlight = 0;
  log: string[] | null = null;
  name = 'table';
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
      this.inFlight += 1;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      this.log?.push(`${this.name}:start`);
      try {
        if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
        if (this.failing) throw new Error('player hud upsert failed');
        this.writes.push(structuredClone(rows));
        const refused: string[] = [];
        for (const r of rows) {
          const cur = this.rows.get(r.k);
          if (cur ? cur.rev === r.base_rev : r.base_rev === 0)
            this.rows.set(r.k, { rev: r.base_rev + 1, profile: structuredClone(r.profile) });
          else refused.push(r.k);
        }
        return refused;
      } finally {
        this.inFlight -= 1;
      }
    },
  };
  profile(k: string) {
    return this.rows.get(k)?.profile as
      | {
          hands: number;
          wm: number;
          c: Record<string, [number, number]>;
          open?: boolean;
          why?: string;
          at?: number;
        }
      | undefined;
  }
  /** rows written, the sync point left out */
  profileWrites(): number {
    return this.writes.flat().filter((r) => r.k !== PLAYER_HUD_SYNC_KEY).length;
  }
}

/** hand_history, as fn_opponent_hud_hands_page pages it: oldest first, after (at, id), up to untilIso */
class FakeHands {
  rows: Record<string, unknown>[] = [];
  pages: [string, string, number, string | undefined][] = [];
  failing = false;
  add(hand: FixtureHand): Record<string, unknown> {
    const row = fixtureRow(hand);
    this.rows.push(row);
    return row;
  }
  page = async (
    afterAt: string,
    afterId: string,
    limit: number,
    _signal: AbortSignal,
    untilIso?: string
  ): Promise<{ id: string; created_at: string }[]> => {
    this.pages.push([afterAt, afterId, limit, untilIso]);
    if (this.failing) throw new Error('hands page failed');
    return this.rows
      .filter((r) => {
        const at = String(r.created_at);
        const id = String(r.id);
        return (at > afterAt || (at === afterAt && id > afterId)) && (!untilIso || at <= untilIso);
      })
      .sort((a, b) =>
        String(a.created_at) === String(b.created_at)
          ? String(a.id).localeCompare(String(b.id))
          : String(a.created_at).localeCompare(String(b.created_at))
      )
      .slice(0, limit) as { id: string; created_at: string }[];
  };
}

// three-handed 50/100: the button shoves 8bb, the small blind folds, the big blind calls
const shove = (
  id: number,
  at: number,
  tournament: number | null = null,
  seats: [number, number, number] = [1, 2, 3]
): FixtureHand => ({
  id,
  at,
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
const fk = (format: string, n: number) => `nlh|${format}|${U(n)}`;
const settle = () => vi.advanceTimersByTimeAsync(0);

interface World {
  format: FakeTable;
  versus: FakeTable;
  hands: FakeHands;
  alerts: [boolean, string][];
}
const world = (): World => ({
  format: new FakeTable(),
  versus: new FakeTable(),
  hands: new FakeHands(),
  alerts: [],
});
const depsOf = (
  w: World,
  extra: Partial<PlayerHudFormatStoreDeps> = {}
): PlayerHudFormatStoreDeps => ({
  format: w.format.deps,
  versus: w.versus.deps,
  tournamentGroup: async () => 'tournament',
  alert: (firing, summary) => void w.alerts.push([firing, summary]),
  now: () => Date.now(),
  ...extra,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  setPlayerHudRolloutForTest(null);
  setPlayerHudFormatStoreForTest(null);
  setPlayerHudLifetimeArmForTest(null);
  setPlayerHudHandListener(null);
  setOpponentHudStoreForTest(null);
  vi.useRealTimers();
});

describe('REVIEW M8: one parse per accepted hand', () => {
  it('the recorder takes the record the lifetime store has just built; it parses for itself only when there is none', async () => {
    const w = world();
    const store = new PlayerHudFormatStore(depsOf(w));
    setPlayerHudFormatStoreForTest(store);
    setPlayerHudRolloutForTest(2);
    const lifetime = new OpponentHudStore({
      read: async () => [],
      recent: async () => [],
      upsert: async () => [],
      now: () => Date.now(),
    });
    setOpponentHudStoreForTest(lifetime);
    // the lifetime store is maintaining: handHistory.ts calls it first, then the recorder, with the same hand
    lifetime.setPlayerHudReason(true);
    await settle();
    const accept = (hand: FixtureHand) => {
      const { id, created_at, ...rest } = fixtureRow(hand);
      opponentHudOnAcceptedHand({ ...rest, id, created_at });
      playerHudOnAcceptedHand(rest, id as string, created_at as string);
    };
    accept(shove(1, T0 + 1000));
    accept(shove(2, T0 + 2000));
    expect(store.stats()).toMatchObject({ hands: 2, sharedParses: 2, ownParses: 0 });
    // the lifetime store is not maintaining: nothing to take, so the recorder parses
    lifetime.setPlayerHudReason(false);
    await settle();
    accept(shove(3, T0 + 3000));
    expect(store.stats()).toMatchObject({ hands: 3, sharedParses: 2, ownParses: 1 });
    await settle();
    // the counts are the same whichever way the record came
    const shared = store.formatProfile(U(1), 'nlh', 'cash');
    expect(shared).toMatchObject({ hands: 3, c: { vpip: [3, 3], pfr: [3, 3] } });
    const own = new PlayerHudFormatStore(depsOf(world()));
    own.setArmed(true);
    for (const n of [1, 2, 3]) own.onAcceptedHand(fixtureRow(shove(n, T0 + n * 1000)));
    await settle();
    expect(own.formatProfile(U(1), 'nlh', 'cash')?.c).toEqual(shared?.c);
    expect(own.stats()).toMatchObject({ sharedParses: 0, ownParses: 3 });
    lifetime.stop();
  });
});

describe('REVIEW M8: eviction', () => {
  it('nothing on the per-hand path walks the cache, and unsaved work is never dropped whatever the ceiling', async () => {
    const source = readFileSync(join(HERE, 'PlayerHudFormatStore.ts'), 'utf8');
    // room is made in ensure (a new key) and at the end of a save; the per-hand flush no longer evicts
    const flush = source.split('  flush(): void {')[1].split('\n  }\n')[0];
    expect(flush).not.toMatch(/evict/);
    expect(source).not.toMatch(/dropped \+= 1/);
    const some = source
      .split('  private evictSome(inserted: string): void {')[1]
      .split('\n  }\n')[0];
    expect(some).toContain('looked >= PLAYER_HUD_EVICT_SCAN');
    expect(PLAYER_HUD_EVICT_SCAN).toBe(64);

    // the database is down for a long time: forty times the ceiling of unsaved profiles
    const w = world();
    w.format.failing = true;
    const s = new PlayerHudFormatStore(depsOf(w, { cacheMax: { format: 6 } }));
    s.setArmed(true);
    for (let t = 0; t < 80; t++)
      s.onAcceptedHand(
        fixtureRow(shove(t + 1, T0 + t * 1000, null, [t * 3 + 1, t * 3 + 2, t * 3 + 3]))
      );
    await settle();
    await s.persist();
    expect(s.stats()).toMatchObject({ formatProfiles: 240, formatUnsaved: 240, formatDropped: 0 });
    // it comes back: everything is saved, every hand is there, and only then does the cache shrink
    w.format.failing = false;
    await s.persist();
    expect(w.format.rows.size).toBe(240);
    for (let n = 1; n <= 240; n++) expect(w.format.profile(fk('cash', n))?.hands, `${n}`).toBe(1);
    expect(s.stats()).toMatchObject({ formatProfiles: 6, formatUnsaved: 0, formatDropped: 0 });
  });

  it('a key that is being inserted is never the one let go (its caller is about to count into it)', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w, { cacheMax: { format: 3 } }));
    s.setArmed(true);
    // six clean entries past a ceiling of three would each be the oldest clean entry at the moment it is inserted
    for (let t = 0; t < 6; t++) {
      s.onAcceptedHand(
        fixtureRow(shove(t + 1, T0 + t * 1000, null, [t * 3 + 1, t * 3 + 2, t * 3 + 3]))
      );
      await settle();
      await s.persist();
    }
    await s.persist();
    // every hand of every player reached the database: none was counted into an entry already thrown away
    for (let n = 1; n <= 18; n++) expect(w.format.profile(fk('cash', n))?.hands, `${n}`).toBe(1);
  });
});

describe('REVIEW M2, M3: what is saved first, and inside the deadline', () => {
  it('the graceful stop saves the usage and trial counts first, then both profile tables in parallel batches', async () => {
    const w = world();
    const log: string[] = [];
    w.format.log = log;
    w.format.name = 'format';
    w.versus.log = log;
    w.versus.name = 'versus';
    // every database call takes 300 ms
    w.format.delayMs = 300;
    w.versus.delayMs = 300;
    const s = new PlayerHudFormatStore(depsOf(w));
    setPlayerHudFormatStoreForTest(s);
    setPlayerHudRolloutForTest(2);
    s.setArmed(true);
    playerHudAlsoPersist(async () => {
      log.push('counts:start');
      await new Promise((r) => setTimeout(r, 300));
      log.push('counts:done');
      return true;
    });
    // 2,001 unsaved format profiles (667 tables of three), and an entitled viewer's pairs
    s.noteEntitledViewer(U(1));
    for (let t = 0; t < 667; t++)
      s.onAcceptedHand(
        fixtureRow(shove(t + 1, T0 + t * 10, null, [t * 3 + 1, t * 3 + 2, t * 3 + 3]))
      );
    await settle();
    expect(s.stats().formatUnsaved).toBe(2001);
    const stop = persistPlayerHudBeforeExit(8_000);
    await vi.advanceTimersByTimeAsync(8_000);
    await stop;
    // the counts went out before the first profile call began
    expect(log.slice(0, 2)).toEqual(['counts:start', 'counts:done']);
    expect(log.indexOf('counts:done')).toBeLessThan(log.indexOf('format:start'));
    // 2,001 rows in batches of 100, four at a time: 21 calls in 6 rounds of 300 ms, far inside 8 s.
    // One call after another of 25 rows (the old save) is 81 calls, 24 seconds: cut off at a third.
    expect([PLAYER_HUD_PERSIST_BATCH, PLAYER_HUD_PERSIST_PARALLEL]).toEqual([100, 4]);
    expect(w.format.maxInFlight).toBe(PLAYER_HUD_PERSIST_PARALLEL);
    expect(w.format.rows.size).toBe(2001);
    expect(w.versus.rows.size).toBe(2);
    expect(s.stats()).toMatchObject({ formatUnsaved: 0, versusUnsaved: 0 });
    // the two tables were being written at the same time
    expect(log.indexOf('versus:start')).toBeLessThan(log.lastIndexOf('format:start'));
  });

  it('oldest unsaved first: when a save is cut short, what waited longest is what got out', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w));
    s.setArmed(true);
    // 300 players, each first changed a second after the one before
    for (let t = 0; t < 100; t++) {
      s.onAcceptedHand(
        fixtureRow(shove(t + 1, T0 + t * 1000, null, [t * 3 + 1, t * 3 + 2, t * 3 + 3]))
      );
      await vi.advanceTimersByTimeAsync(1000);
    }
    // the players of the FIRST hand play again last: they are still the oldest unsaved
    s.onAcceptedHand(fixtureRow(shove(500, T0 + 200_000)));
    await settle();
    await s.persist();
    const first = w.format.writes[0].map((r) => r.k);
    expect(first.slice(0, 3)).toEqual([fk('cash', 1), fk('cash', 2), fk('cash', 3)]);
    expect(first).toHaveLength(100);
  });

  it('between the 30-minute saves the counts are saved every five minutes, and never a profile with them', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w));
    s.setArmed(true);
    const flushed: number[] = [];
    s.alsoPersist(async () => void flushed.push(Date.now() - T0));
    s.onAcceptedHand(fixtureRow(shove(1, T0)));
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS - 1);
    expect(PLAYER_HUD_USAGE_FLUSH_MS).toBe(5 * 60_000);
    expect(flushed).toEqual([1, 2, 3, 4, 5].map((n) => n * PLAYER_HUD_USAGE_FLUSH_MS));
    expect(w.format.writes).toEqual([]);
  });
});

describe('a save that keeps failing is said out loud', () => {
  it('two failing profile saves in a row raise the alert once; the first clean save resolves it', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w));
    s.setArmed(true);
    s.onAcceptedHand(fixtureRow(shove(1, T0)));
    await settle();
    w.format.failing = true;
    await s.persist();
    expect(PLAYER_HUD_SAVE_ALERT_AFTER).toBe(2);
    expect(w.alerts).toEqual([]);
    await s.persist();
    expect(w.alerts).toHaveLength(1);
    expect(w.alerts[0][0]).toBe(true);
    expect(w.alerts[0][1]).toMatch(/could not save its profiles 2 times in a row/);
    await s.persist();
    await s.persist();
    // raised once, not once a save
    expect(w.alerts).toHaveLength(1);
    w.format.failing = false;
    await s.persist();
    expect(w.alerts).toEqual([w.alerts[0], [false, 'the player HUD saves again']]);
    expect(w.format.rows.size).toBe(3);
  });

  it('a usage or trial save that keeps failing raises it too, on the short timer, with the profiles untouched', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(depsOf(w));
    s.setArmed(true);
    let ok = false;
    // the meter's own flush answers false when its batch was not written
    s.alsoPersist(async () => ok);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    // the 30-minute save ran the step and it failed; the save after it fails again
    expect(w.alerts).toEqual([]);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(w.alerts.map((a) => a[0])).toEqual([true]);
    expect(w.alerts[0][1]).toMatch(/usage and trial counts/);
    ok = true;
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(w.alerts.map((a) => a[0])).toEqual([true, false]);
  });

  it('an alert sink that throws never reaches the save', async () => {
    const w = world();
    const s = new PlayerHudFormatStore(
      depsOf(w, {
        alert: () => {
          throw new Error('sink down');
        },
      })
    );
    s.setArmed(true);
    s.onAcceptedHand(fixtureRow(shove(1, T0)));
    await settle();
    w.format.failing = true;
    await s.persist();
    await expect(s.persist()).resolves.toBeUndefined();
  });
});

describe('REVIEW M3: a restart is caught up from the hand record (the sync point)', () => {
  /** an engine process: its store over the shared database and the shared hand record */
  const process = (w: World, extra: Partial<PlayerHudFormatStoreDeps> = {}) => {
    const s = new PlayerHudFormatStore(
      depsOf(w, { handsPage: w.hands.page, sleep: async () => undefined, ...extra })
    );
    s.setArmed(true);
    return s;
  };
  /** the process dies: its timers never fire again and nothing it held is saved */
  const crash = (s: PlayerHudFormatStore) => (s as unknown as { stopTimers(): void }).stopTimers();
  /** a hand is accepted NOW: it is in the hand record and the live process (if any) is told. A second passes. */
  let handSeq = 0;
  const deal = async (
    w: World,
    s: PlayerHudFormatStore | null,
    tournament: number | null = null,
    seats: [number, number, number] = [1, 2, 3]
  ) => {
    const row = w.hands.add(shove(++handSeq, Date.now(), tournament, seats));
    s?.onAcceptedHand(row);
    await vi.advanceTimersByTimeAsync(1000);
  };
  const sync = (w: World) => w.format.profile(PLAYER_HUD_SYNC_KEY);
  const hands = (w: World, format = 'cash', n = 1) => w.format.profile(fk(format, n))?.hands;
  beforeEach(() => {
    handSeq = 0;
  });

  it('NO WRITE PER HAND: the sync point is one row at a save, however many hands are dealt', async () => {
    const w = world();
    const s = process(w);
    for (let n = 1; n <= 500; n++) await deal(w, s);
    // the arming wrote the sync point once (open, at the arming time); 500 hands wrote nothing
    expect(w.format.writes.flat().map((r) => r.k)).toEqual([PLAYER_HUD_SYNC_KEY]);
    expect(sync(w)).toMatchObject({ open: true, wm: T0, why: 'save' });
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS - 500_000);
    // one save: the three profiles and the sync point moved to the start of that save
    expect(w.format.profileWrites()).toBe(3);
    expect(sync(w)).toMatchObject({ open: true, wm: T0 + PLAYER_HUD_PERSIST_MS });
    expect(hands(w)).toBe(500);
  });

  it('a crash: the hands the dead process had counted and not saved are counted again, each once', async () => {
    const w = world();
    const a = process(w);
    for (let n = 1; n <= 40; n++) await deal(w, a);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS - 40_000);
    expect(hands(w)).toBe(40);
    const savedAt = Date.now();
    // sixty more hands, cash and a tournament, counted and never saved: the process dies
    for (let n = 41; n <= 100; n++) await deal(w, a, n % 2 ? 4 : null);
    crash(a);
    await vi.advanceTimersByTimeAsync(19 * 60_000);
    expect(hands(w)).toBe(40);
    const writesBefore = w.format.writes.length;

    // the new process
    const b = process(w);
    const armedAt = Date.now();
    await deal(w, b);
    // the sync point is still OPEN and was written 20 minutes ago: its writer may be alive, so nothing yet
    expect(b.stats()).toMatchObject({ catchUpRuns: 0, catchUpDone: 0 });
    expect(w.hands.pages).toEqual([]);
    // it is not rewritten: 35 minutes after its last write its writer is gone
    await vi.advanceTimersByTimeAsync(savedAt + PLAYER_HUD_SYNC_STALE_MS - Date.now());
    await deal(w, b);
    await settle();
    expect(b.stats()).toMatchObject({ catchUpRuns: 1, catchUpDone: 1, catchUpApplied: 180 });
    // read from the sync point, less the margin, up to this process's arming
    expect(w.hands.pages[0][0]).toBe(new Date(savedAt - 60_000).toISOString());
    expect(w.hands.pages[0][3]).toBe(new Date(armedAt).toISOString());
    // saved straight away
    expect(w.format.writes.length).toBeGreaterThan(writesBefore);
    await b.persist();
    // every hand once: 40 saved by the dead process, 60 read back (30 cash, 30 tournament), 2 dealt by the new one
    expect(hands(w)).toBe(72);
    expect(hands(w, 'tournament')).toBe(30);
    expect(w.format.profile(fk('cash', 1))?.c.vpip).toEqual([72, 72]);
    expect(w.format.profile(fk('tournament', 1))?.c.openShove).toEqual([30, 30]);
    expect(sync(w)).toMatchObject({ open: true });
    // and a third process after a clean stop of the second reads nothing back twice
    await b.flushForExit();
    expect(sync(w)).toMatchObject({ open: false, why: 'exit' });
    const c = process(w);
    await deal(w, c);
    await settle();
    expect(c.stats()).toMatchObject({ catchUpRuns: 1, catchUpApplied: 0, catchUpDone: 1 });
    await c.persist();
    expect(hands(w)).toBe(73);
    expect(hands(w, 'tournament')).toBe(30);
  });

  it('a graceful stop cut short: what it saved is not counted again, what it did not is read back', async () => {
    const w = world();
    const a = process(w);
    await deal(w, a);
    await a.persist();
    // 150 more hands of the same three players, and sixty at a second table of three others
    for (let n = 2; n <= 151; n++) await deal(w, a);
    for (let n = 0; n < 60; n++) await deal(w, a, null, [4, 5, 6]);
    // the exit deadline cuts the save: the first table's three rows land, the second table's never do
    const upsert = w.format.deps.upsert;
    w.format.deps.upsert = async (rows) => {
      const mine = rows.filter((r) => [fk('cash', 1), fk('cash', 2), fk('cash', 3)].includes(r.k));
      if (mine.length) await upsert(mine);
      throw new Error('cut off by the deadline');
    };
    await a.flushForExit();
    w.format.deps.upsert = upsert;
    expect(hands(w)).toBe(151);
    expect(w.format.profile(fk('cash', 4))).toBeUndefined();
    // the stop did not finish clean, so it did not close the sync point
    expect(sync(w)).toMatchObject({ open: true });

    await vi.advanceTimersByTimeAsync(PLAYER_HUD_SYNC_STALE_MS);
    const b = process(w);
    await deal(w, b);
    await settle();
    await b.persist();
    // players 1-3: 151 were saved by the dead process (far more than the 128 ids a profile remembers) and are NOT
    // counted twice; players 4-6: all sixty are read back
    expect(hands(w)).toBe(152);
    expect(w.format.profile(fk('cash', 1))?.c.vpip).toEqual([152, 152]);
    expect(hands(w, 'cash', 4)).toBe(60);
    expect(w.format.profile(fk('cash', 4))?.c.vpip).toEqual([60, 60]);
  });

  it('a clean graceful stop closes the sync point and the successor reads back nothing new, at once', async () => {
    const w = world();
    const a = process(w);
    for (let n = 1; n <= 30; n++) await deal(w, a);
    const stoppedAt = Date.now();
    await a.flushForExit();
    expect(sync(w)).toMatchObject({ open: false, why: 'exit', wm: stoppedAt });
    expect(hands(w)).toBe(30);
    await vi.advanceTimersByTimeAsync(5_000);
    const b = process(w);
    await deal(w, b);
    await settle();
    // caught up immediately (no waiting on a closed sync point): the hands inside the margin were read and every
    // one of them was already in the stored rows
    // (the thirty, and the successor's own first hand, which it had just counted live)
    expect(b.stats()).toMatchObject({ catchUpRuns: 1, catchUpHands: 31, catchUpApplied: 0 });
    await b.persist();
    expect(hands(w)).toBe(31);
  });

  it('recording switched off is not a gap: nothing dealt while it was off is read back', async () => {
    const w = world();
    const a = process(w);
    await deal(w, a);
    a.setArmed(false);
    await settle();
    expect(sync(w)).toMatchObject({ open: false, why: 'off' });
    expect(hands(w)).toBe(1);
    // an hour of hands while nobody records
    for (let n = 0; n < 60; n++) {
      await deal(w, null);
      await vi.advanceTimersByTimeAsync(59_000);
    }
    a.setArmed(true);
    await deal(w, a);
    await settle();
    expect(w.hands.pages).toEqual([]);
    expect(a.stats()).toMatchObject({ catchUpRuns: 0, catchUpDone: 1 });
    await a.persist();
    expect(hands(w)).toBe(2);
    expect(sync(w)).toMatchObject({ open: true });
  });

  it('bounded: a sync point older than four hours is not read back, and a standby that accepts no hand does nothing', async () => {
    const w = world();
    const a = process(w);
    await deal(w, a);
    await a.flushForExit();
    expect(PLAYER_HUD_CATCHUP_MAX_MS).toBe(4 * 60 * 60_000);
    for (let n = 0; n < 20; n++) await deal(w, null);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_CATCHUP_MAX_MS + 60_000);
    // a standby: armed, warmed, asked for profiles, never told a hand
    const readsBefore = w.format.reads.length;
    const writesBefore = w.format.writes.length;
    const standby = process(w);
    standby.warm([U(1), U(2)], 'nlh', 'cash', []);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(standby.stats()).toMatchObject({ catchUpRuns: 0, catchUpDone: 0, syncWrites: 0 });
    expect(w.format.reads.slice(readsBefore).flat()).not.toContain(PLAYER_HUD_SYNC_KEY);
    expect(w.format.writes.length).toBe(writesBefore);
    expect(sync(w)).toMatchObject({ open: false, why: 'exit' });
    crash(standby);
    // the leader: too old to read back; counted, and it starts from here
    const b = process(w);
    await deal(w, b);
    await settle();
    expect(w.hands.pages).toEqual([]);
    expect(b.stats()).toMatchObject({ catchUpSkippedOld: 1, catchUpRuns: 0, catchUpDone: 1 });
    expect(sync(w)).toMatchObject({ open: true });
  });

  it('a catch-up that cannot read is made again at a save, three times in all, then given up and said', async () => {
    const w = world();
    const a = process(w);
    await deal(w, a);
    await a.flushForExit();
    const b = process(w);
    w.hands.failing = true;
    await deal(w, b);
    await settle();
    expect(PLAYER_HUD_CATCHUP_ATTEMPTS).toBe(3);
    expect(b.stats()).toMatchObject({ catchUpDone: 0 });
    // while it is not done this process never moves the sync point: the gap is not papered over
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(sync(w)).toMatchObject({ open: false, why: 'exit' });
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    await settle();
    expect(w.hands.pages).toHaveLength(3);
    expect(b.stats()).toMatchObject({ catchUpAbandoned: 1, catchUpDone: 1 });
    expect(w.alerts.some(([firing, text]) => firing && /could not read back/.test(text))).toBe(
      true
    );
    // not an endless job: no further page is ever asked for
    await vi.advanceTimersByTimeAsync(3 * PLAYER_HUD_PERSIST_MS);
    expect(w.hands.pages).toHaveLength(3);
  });

  it('it is bounded work at an arming, not a job: no timer of its own and no function a sweep could call', () => {
    const source = readFileSync(join(HERE, 'PlayerHudFormatStore.ts'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    // the store's only timers are the two save timers
    expect(code.match(/setInterval\(/g)).toHaveLength(2);
    expect(code).not.toMatch(/cron|schedule\(/i);
    // the migration adds no function for it: the hands come from the reader the lifetime store already uses
    const sql = readFileSync(
      join(
        REPO,
        'supabase',
        'migrations',
        '20261203195942_player_hud_format_and_versus_profiles.sql'
      ),
      'utf8'
    );
    expect(sql).not.toMatch(/catch.?up|repair|backfill|sweep|heal|redrive/i);
    expect(sql).not.toMatch(/cron\./);
  });
});

describe('THE ROLLOUT and what the recorder does at each', () => {
  const recorder = () => {
    const w = world();
    const store = new PlayerHudFormatStore(depsOf(w));
    setPlayerHudFormatStoreForTest(store);
    const lifetime: boolean[] = [];
    setPlayerHudLifetimeArmForTest((on) => void lifetime.push(on));
    const accept = (id: number) => {
      const { id: handId, created_at, ...rest } = fixtureRow(shove(id, Date.now()));
      playerHudOnAcceptedHand(rest, handId as string, created_at as string);
    };
    return { w, store, lifetime, accept };
  };

  it('the setting: default 0, only 1 and 2 are anything else, and 1 is the beta list', () => {
    expect(PLAYER_HUD_ROLLOUT_SETTING).toBe('playerHud.rollout');
    expect(playerHudRollout()).toBe(0);
    for (const value of [undefined, null, 0, 3, -1, 1.5, '2', Number.NaN])
      expect(
        playerHudRolloutFrom({ values: { [PLAYER_HUD_ROLLOUT_SETTING]: value as number } })
      ).toBe(0);
    expect(playerHudRolloutFrom({ values: { [PLAYER_HUD_ROLLOUT_SETTING]: 1 } })).toBe(1);
    expect(playerHudRolloutFrom({ values: { [PLAYER_HUD_ROLLOUT_SETTING]: 2 } })).toBe(2);
    expect(playerHudRolloutFrom(null)).toBe(0);
    expect(playerHudRolloutFrom({})).toBe(0);
    // 1 is the beta list (PlayerHudBetaList.ts); no profiles.role is read anywhere in the rollout or the handler
    expect(PLAYER_HUD_ROLLOUT_BETA).toBe(1);
    for (const f of [
      join(REPO, 'server', 'src', 'services', 'playerHud', 'PlayerHudRollout.ts'),
      join(REPO, 'server', 'src', 'handlers', 'playerHud.ts'),
      join(REPO, 'server', 'src', 'services', 'playerHud', 'PlayerHudEntitlement.ts'),
    ]) {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/\brole\b|STAFF_ROLES|isPlayerHudStaffRole/);
    }
  });

  it('rollout 0: an accepted hand is not read, parsed or counted; nothing is armed, no timer runs', async () => {
    const r = recorder();
    setPlayerHudRolloutForTest(0);
    const touched: string[] = [];
    const guarded = new Proxy(fixtureRow(shove(1, T0)), {
      get(target, key) {
        touched.push(String(key));
        return Reflect.get(target, key);
      },
    });
    playerHudOnAcceptedHand(guarded, H(1), new Date(T0).toISOString());
    expect(touched).toEqual([]);
    expect(playerHudRecorderArmed()).toBe(false);
    expect([r.store.armed(), r.store.stats().hands, r.lifetime]).toEqual([false, 0, []]);
    expect(vi.getTimerCount()).toBe(0);
    expect(r.w.format.reads).toEqual([]);
  });

  it('rollout 1 with no beta viewer: exactly the work of rollout 0', async () => {
    const r = recorder();
    setPlayerHudRolloutForTest(1);
    expect(playerHudRecording()).toBe(false);
    const touched: string[] = [];
    const guarded = new Proxy(fixtureRow(shove(1, T0)), {
      get(target, key) {
        touched.push(String(key));
        return Reflect.get(target, key);
      },
    });
    playerHudOnAcceptedHand(guarded, H(1), new Date(T0).toISOString());
    for (let n = 2; n <= 50; n++) r.accept(n);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(touched).toEqual([]);
    expect([r.store.armed(), r.store.stats().hands, r.lifetime]).toEqual([false, 0, []]);
    expect(vi.getTimerCount()).toBe(0);
    expect([r.w.format.reads, r.w.format.writes]).toEqual([[], []]);
  });

  it("rollout 1: hands are recorded only inside a beta viewer's session, and it ends fifteen minutes after his last request", async () => {
    const r = recorder();
    setPlayerHudRolloutForTest(1);
    r.accept(1);
    expect(r.store.stats().hands).toBe(0);
    // a beta viewer is admitted (handlers/playerHud.ts notes it)
    notePlayerHudBetaServed(Date.now());
    expect(playerHudRecording()).toBe(true);
    r.accept(2);
    r.accept(3);
    expect([r.store.armed(), r.store.stats().hands, r.lifetime]).toEqual([true, 2, [true]]);
    // he keeps asking: the session goes on
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_BETA_SESSION_MS - 1000);
    notePlayerHudBetaServed(Date.now());
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_BETA_SESSION_MS - 1000);
    r.accept(4);
    expect(r.store.stats().hands).toBe(3);
    // he leaves: fifteen minutes after his last request the next hand finds the recorder off
    expect(PLAYER_HUD_BETA_SESSION_MS).toBe(15 * 60_000);
    await vi.advanceTimersByTimeAsync(1000);
    r.accept(5);
    await settle();
    expect([r.store.armed(), r.lifetime]).toEqual([false, [true, false]]);
    // what was counted was saved once, and everything is dropped and stopped
    expect(r.w.format.profile(fk('cash', 1))?.hands).toBe(3);
    expect(r.store.stats().formatProfiles).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    r.accept(6);
    expect(r.store.stats().hands).toBe(3);
  });

  it('rollout 2: every accepted hand is recorded with no viewer at all; back to 0 it stops at the next hand', async () => {
    const r = recorder();
    setPlayerHudRolloutForTest(2);
    expect(playerHudRecording()).toBe(true);
    r.accept(1);
    r.accept(2);
    expect([r.store.armed(), r.store.stats().hands, r.lifetime]).toEqual([true, 2, [true]]);
    setPlayerHudRolloutForTest(0);
    r.accept(3);
    await settle();
    expect([r.store.armed(), r.store.stats().hands, r.lifetime]).toEqual([false, 2, [true, false]]);
    expect(r.w.format.profile(fk('cash', 1))?.hands).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the lifetime store is told once per change, and a throw from it never reaches settlement', async () => {
    const r = recorder();
    setPlayerHudLifetimeArmForTest(() => {
      throw new Error('lifetime store unavailable');
    });
    setPlayerHudRolloutForTest(2);
    expect(() => r.accept(1)).not.toThrow();
    expect(r.store.stats().hands).toBe(1);
  });
});

describe('REVIEW H1, M1: the trial and the usage count are metered where a hand is accepted', () => {
  it('every accepted hand tells the listener who was dealt in, once, Lightning hands too', async () => {
    const w = world();
    const store = new PlayerHudFormatStore(depsOf(w));
    setPlayerHudFormatStoreForTest(store);
    setPlayerHudRolloutForTest(2);
    const usage: string[] = [];
    const entitlement = new PlayerHudEntitlement({
      now: () => Date.now(),
      readMembership: async () => ({ is_vip: false }),
      trialAllowance: 3,
      meterUsage: (userId) => void usage.push(userId),
    });
    setPlayerHudHandListener((handId, dealt) => entitlement.onAcceptedHand(handId, dealt));
    expect(await entitlement.access(U(1))).toEqual({ access: 'trial', trialHandsLeft: 3 });
    entitlement.noteServed(U(1), 'trial');
    const accept = (hand: FixtureHand, lightning = false) => {
      const { id, created_at, ...rest } = fixtureRow(hand);
      // a Lightning settlement passes no time: its row carries its own ended_at
      if (lightning) playerHudOnAcceptedHand(rest, id as string);
      else playerHudOnAcceptedHand(rest, id as string, created_at as string);
    };
    accept(shove(1, T0 + 1000));
    // a tournament hand whose format is still being read is metered at once all the same
    accept(shove(2, T0 + 2000, 9));
    // a hand he is not in
    accept(shove(3, T0 + 3000, null, [4, 5, 6]));
    accept(shove(4, T0 + 4000), true);
    expect(entitlement.trialHandsUsed(U(1))).toBe(3);
    expect(usage).toEqual([U(1), U(1), U(1)]);
    expect(await entitlement.access(U(1))).toEqual({ access: 'locked' });
    accept(shove(5, T0 + 5000));
    expect(entitlement.trialHandsUsed(U(1))).toBe(3);
    // a listener that throws never reaches settlement, and the hand is still counted
    setPlayerHudHandListener(() => {
      throw new Error('listener down');
    });
    expect(() => accept(shove(6, T0 + 6000))).not.toThrow();
    await settle();
    expect(store.formatProfile(U(1), 'nlh', 'cash')?.hands).toBe(4);
    expect(T(9)).toBeTruthy();
  });

  it('a listener and a save step registered before any store exists are given to it when it is made', async () => {
    const seen: string[] = [];
    setPlayerHudHandListener((handId) => void seen.push(handId));
    const step = vi.fn(async () => true);
    playerHudAlsoPersist(step);
    // rollout 1 with no beta viewer yet: this is when handlers/playerHud.ts builds its dependencies
    setPlayerHudRolloutForTest(1);
    expect(playerHudRecorderArmed()).toBe(false);
    const w = world();
    const store = new PlayerHudFormatStore(depsOf(w));
    // registering again against the store that now exists is what the production path does at creation
    setPlayerHudFormatStoreForTest(store);
    setPlayerHudHandListener((handId) => void seen.push(handId));
    playerHudAlsoPersist(step);
    notePlayerHudBetaServed(Date.now());
    const { id, created_at, ...rest } = fixtureRow(shove(1, T0));
    playerHudOnAcceptedHand(rest, id as string, created_at as string);
    expect(seen).toEqual([H(1)]);
    await store.persist();
    expect(step).toHaveBeenCalledTimes(1);
  });
});

describe('every label the engine sends a player (review J)', () => {
  it("passes the repository's own Title Case rule, and carries no em dash and no currency sign", async () => {
    // the rule itself, from the gate that checks page and server copy (scripts/ci/check-title-case.mjs)
    const gate = (await import(
      /* @vite-ignore */ join(REPO, 'scripts', 'ci', 'check-title-case.mjs')
    )) as { titleCaseText(text: string): string };
    const labels = new Set<string>();
    for (const spec of PLAYER_HUD_STAT_SPECS) {
      labels.add(spec.label);
      labels.add(spec.title);
    }
    // every group and statistic a packet can carry, on every format, with every counter the profiles can hold
    const profile = emptyHudProfile(U(1), 'nlh');
    profile.hands = 900;
    profile.recAt = T0;
    profile.life = Object.fromEntries(
      PLAYER_HUD_STAT_SPECS.flatMap((s) =>
        s.source.kind === 'stat'
          ? [s.source.stat]
          : s.source.kind === 'pool'
            ? [...s.source.stats]
            : []
      ).map((stat) => [stat, [60, 20]])
    );
    profile.xc = Object.fromEntries(
      PLAYER_HUD_STAT_SPECS.flatMap((s) =>
        s.source.kind === 'exact' ? [...s.source.opps, ...s.source.hits] : []
      ).map((key) => [key, 40])
    );
    const versus = emptyPlayerHudVersusProfile(U(2), U(1), 'nlh');
    versus.hands = 30;
    for (const key of PLAYER_HUD_VERSUS_KEYS) versus.c[key] = [30, 10];
    for (const format of ['cash', 'tournament', 'sng', 'satellite', 'spin'] as const) {
      const group = format === 'spin' ? 'spin' : format === 'cash' ? 'cash' : 'tournament';
      const counts = emptyPlayerHudFormatProfile(U(1), 'nlh', group);
      counts.hands = 60;
      for (const key of playerHudFormatCounterKeys(group)) counts.c[key] = [40, 10];
      for (const size of [undefined, '3h', 'hu'] as const) {
        const rows = playerHudFormatCountRows(counts, size);
        for (const stat of buildPlayerHudFormatSeat(profile, {}, format, T0, rows).plate)
          labels.add(stat.label);
        for (const g of buildPlayerHudFormatGroups(
          profile,
          {},
          format,
          T0,
          rows,
          playerHudVersusCountRows(versus)
        )) {
          labels.add(g.label);
          for (const stat of g.stats) labels.add(stat.label);
        }
      }
    }
    // the refusals a client may show
    const handler = readFileSync(join(REPO, 'server', 'src', 'handlers', 'playerHud.ts'), 'utf8');
    for (const m of handler.matchAll(/'((?:[A-Z][A-Za-z]*)(?: [A-Z][A-Za-z]*)+)'/g))
      labels.add(m[1]);
    expect(labels.size).toBeGreaterThan(100);
    expect(labels).toContain('Won At SD');
    expect(labels).toContain('Short Stack');
    expect(labels).toContain('Versus You');
    expect(labels).toContain('This Game Has No HUD Yet');
    const offenders: string[] = [];
    for (const text of labels) {
      if (gate.titleCaseText(text) !== text) offenders.push(`not Title Case: ${text}`);
      // U+2014 (the em dash), and a dollar, pound or euro sign or their full-width and small forms
      if (/[\u2014$\uff04\ufe69\u00a3\u20ac]/.test(text)) offenders.push(`forbidden mark: ${text}`);
    }
    expect(offenders).toEqual([]);
    // the old short label, for the record: the dollar sign is what the arena strips from display copy
    expect(/[$]/.test('W$SD')).toBe(true);
    expect([...labels].some((l) => l.includes('W$SD'))).toBe(false);
  });
});
