/**
 * BY POSITION AND TODAY (wave 3 lane D, 2026-12-06): the position groups, the counts, the Chicago day, the store's
 * saves across a restart and a day change, and the packet's sample bands.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handRecordFromRow,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import { fixtureRow, U, T0, type FixtureHand } from './PlayerHudFormatFixtures.js';
import {
  PLAYER_HUD_POSITION_KEYS,
  applyPlayerHudTodayHand,
  emptyPlayerHudTodayProfile,
  extractPlayerHudPositionTodayCounts,
  playerHudChicagoDay,
  playerHudPositionsOf,
  playerHudTodayCountRows,
  validPlayerHudPositionProfile,
  validPlayerHudTodayProfile,
} from './PlayerHudPositionToday.js';
import { PLAYER_HUD_HANDS_SHOWN_CAP, PLAYER_HUD_SAMPLE_SHOWN_CAP } from './PlayerHudContract.js';
import { playerHudShownPlayerPacket } from './PlayerHudSampleBands.js';
import {
  buildPlayerHudPositionRows,
  buildPlayerHudToday,
} from './PlayerHudPositionTodayBuilder.js';
import {
  PLAYER_HUD_PERSIST_MS,
  PLAYER_HUD_SCHEMA_MISSING,
  PlayerHudFormatStore,
  type PlayerHudFormatStoreDeps,
  type PlayerHudSaveRow,
  type PlayerHudStoredRow,
} from './PlayerHudFormatStore.js';

const rec = (h: FixtureHand): HudHandRecord => {
  const r = handRecordFromRow(fixtureRow(h));
  if (typeof r === 'string') throw new Error(r);
  return r;
};

/** six-max, button 6: 1 SB, 2 BB, 3 EP opens, 4 MP calls, 5 CO folds, 6 BTN three-bets, everyone folds to him */
const sixMax = (id: number, at?: number): FixtureHand => ({
  id,
  at,
  button: 6,
  stacks: { 1: 10_000, 2: 10_000, 3: 10_000, 4: 10_000, 5: 10_000, 6: 10_000 },
  acts: [
    [1, 'sb', 50],
    [2, 'bb', 100],
    [3, 'raise', 300],
    [4, 'call'],
    [5, 'fold'],
    [6, 'raise', 900],
    [1, 'fold'],
    [2, 'fold'],
    [3, 'fold'],
    [4, 'fold'],
  ],
  winners: [6],
});

describe('the six position groups', () => {
  const seatsOf = (n: number, button: number) => {
    const stacks: Record<number, number> = {};
    for (let s = 1; s <= n; s++) stacks[s] = 1000;
    const order = Array.from({ length: n }, (_, i) => ((button + i) % n) + 1);
    return rec({
      id: 1,
      button,
      stacks,
      acts: [
        [order[0], 'sb', 50],
        [order[1], 'bb', 100],
      ],
    });
  };
  const named = (r: HudHandRecord) => {
    const m = playerHudPositionsOf(r);
    return r.seats.map((s) => m.get(s.userId) ?? '-').join(',');
  };
  it('six-max is EP, MP, CO, BTN, SB, BB', () => {
    expect(named(seatsOf(6, 6))).toBe('SB,BB,EP,MP,CO,BTN');
  });
  it('nine-handed is three early, two middle, cutoff, button and blinds', () => {
    expect(named(seatsOf(9, 9))).toBe('SB,BB,EP,EP,EP,MP,MP,CO,BTN');
  });
  it('a short table loses middle first, then early', () => {
    expect(named(seatsOf(5, 5))).toBe('SB,BB,EP,CO,BTN');
    expect(named(seatsOf(4, 4))).toBe('SB,BB,CO,BTN');
    expect(named(seatsOf(3, 3))).toBe('SB,BB,BTN');
  });
  it('heads-up: the button and the big blind', () => {
    expect(named(seatsOf(2, 2))).toBe('BB,BTN');
  });
  it('the order follows the button round the table', () => {
    expect(named(seatsOf(6, 3))).toBe('MP,CO,BTN,SB,BB,EP');
  });
  it('a hand with no usable button gives no position', () => {
    const r = seatsOf(6, 6);
    expect(playerHudPositionsOf({ ...r, button: null }).size).toBe(0);
    expect(playerHudPositionsOf({ ...r, button: 42 }).size).toBe(0);
  });
});

describe('the counts of one hand', () => {
  it('counts VPIP, PFR and 3-Bet under each player position, and the same events for today', () => {
    const r = rec(sixMax(1));
    const c = extractPlayerHudPositionTodayCounts(r);
    expect(c.position.get(U(3))!.get('vpip@EP')).toEqual([1, 1]);
    expect(c.position.get(U(3))!.get('pfr@EP')).toEqual([1, 1]);
    expect(c.position.get(U(4))!.get('vpip@MP')).toEqual([1, 1]);
    expect(c.position.get(U(4))!.get('pfr@MP')).toEqual([1, 0]);
    expect(c.position.get(U(5))!.get('vpip@CO')).toEqual([1, 0]);
    expect(c.position.get(U(6))!.get('threeBet@BTN')).toEqual([1, 1]);
    expect(c.today.get(U(6))!.get('threeBet')).toEqual([1, 1]);
    expect(c.today.get(U(3))!.get('vpip')).toEqual([1, 1]);
    // every dealt player has an entry, and every key is one the profile registers
    expect(c.position.size).toBe(6);
    for (const m of c.position.values())
      for (const k of m.keys()) expect(PLAYER_HUD_POSITION_KEYS).toContain(k);
  });
  it('a player position split sums to his own totals of the same hands', () => {
    const c = extractPlayerHudPositionTodayCounts(rec(sixMax(1)));
    for (const [user, m] of c.position)
      for (const stat of ['vpip', 'pfr', 'threeBet']) {
        let n = 0;
        let h = 0;
        for (const [k, v] of m)
          if (k.startsWith(`${stat}@`)) {
            n += v[0];
            h += v[1];
          }
        const t = c.today.get(user)!.get(stat) ?? [0, 0];
        expect([n, h]).toEqual(t);
      }
  });
});

describe('the Chicago day', () => {
  it('is the America/Chicago calendar date, across daylight saving', () => {
    // 2026-12-07 05:59 UTC is 23:59 on Dec 6 in Chicago (CST, UTC-6); 06:00 UTC is midnight
    expect(playerHudChicagoDay(Date.UTC(2026, 11, 7, 5, 59))).toBe('2026-12-06');
    expect(playerHudChicagoDay(Date.UTC(2026, 11, 7, 6, 0))).toBe('2026-12-07');
    // July is CDT, UTC-5
    expect(playerHudChicagoDay(Date.UTC(2026, 6, 4, 4, 59))).toBe('2026-07-03');
    expect(playerHudChicagoDay(Date.UTC(2026, 6, 4, 5, 0))).toBe('2026-07-04');
  });
  it('a later day starts the profile again; an earlier day is refused', () => {
    const p = emptyPlayerHudTodayProfile(U(3), 'nlh', '2026-12-06');
    const r1 = rec(sixMax(1));
    const c1 = extractPlayerHudPositionTodayCounts(r1);
    expect(applyPlayerHudTodayHand(p, r1, '2026-12-06', c1)).toBe(true);
    expect(applyPlayerHudTodayHand(p, r1, '2026-12-06', c1)).toBe(false); // once
    const r2 = rec(sixMax(2));
    const c2 = extractPlayerHudPositionTodayCounts(r2);
    expect(applyPlayerHudTodayHand(p, r2, '2026-12-07', c2)).toBe(true);
    expect(p.day).toBe('2026-12-07');
    expect(p.hands).toBe(1);
    const r3 = rec(sixMax(3));
    expect(
      applyPlayerHudTodayHand(p, r3, '2026-12-06', extractPlayerHudPositionTodayCounts(r3))
    ).toBe(false);
    expect(validPlayerHudTodayProfile(p)).toBe(true);
    // a profile of another day reads as nothing today
    expect(playerHudTodayCountRows(p, '2026-12-08').hands).toBe(0);
    expect(playerHudTodayCountRows(p, '2026-12-07').hands).toBe(1);
  });
  it('a stored profile with an unknown key or no day is invalid', () => {
    expect(validPlayerHudTodayProfile({ ...emptyPlayerHudTodayProfile(U(1), 'nlh', 'x') })).toBe(
      false
    );
    expect(
      validPlayerHudPositionProfile({
        v: 1,
        kind: 'position',
        user: U(1),
        family: 'nlh',
        hands: 1,
        wm: 1,
        ids: [],
        c: { 'vpip@UTG': [1, 1] },
      })
    ).toBe(false);
  });
});

describe('the packet: raw rates, true counts, and the bands at the send point', () => {
  it('builds from the full sample; the opponent send point bands every count and keeps the rate', () => {
    const rows = [{ id: 'vpip@BTN', label: 'VPIP', n: 4_000, hits: 1_000 }];
    const pos = buildPlayerHudPositionRows(rows)!;
    expect(pos.map((p) => p.id)).toEqual(['EP', 'MP', 'CO', 'BTN', 'SB', 'BB']);
    expect(pos[3].vpip).toEqual({ pct: 25, n: 4_000 });
    expect(pos[0].vpip).toEqual({ pct: null, n: 0 });
    const today = buildPlayerHudToday(
      { hands: 9_000, rows: [{ id: 'vpip', label: 'VPIP', n: 9_000, hits: 900 }] },
      '2026-12-06'
    )!;
    expect(today.hands).toBe(9_000);
    expect(Object.keys(today)).toEqual(['day', 'hands', 'vpip', 'pfr', 'threeBet', 'wtsd']);
    expect(today.vpip).toEqual({ n: 9_000, pct: 10 });
    const shown = playerHudShownPlayerPacket({
      v: 1,
      userId: 'u',
      family: 'nlh',
      format: 'cash',
      access: 'vip',
      hands: 9_000,
      confidence: 3,
      groups: [],
      byPosition: pos,
      today,
    });
    expect(shown.byPosition![3].vpip).toEqual({ pct: 25, n: PLAYER_HUD_SAMPLE_SHOWN_CAP });
    expect(shown.today!.hands).toBe(PLAYER_HUD_HANDS_SHOWN_CAP);
    expect(shown.today!.vpip).toEqual({ pct: 10, n: PLAYER_HUD_SAMPLE_SHOWN_CAP });
    // the builder's own result is not changed by banding a copy
    expect(today.hands).toBe(9_000);
  });
  it('a small sample prints no rate, and no position evidence leaves the section out', () => {
    const pos = buildPlayerHudPositionRows([{ id: 'vpip@SB', label: 'VPIP', n: 3, hits: 3 }])!;
    expect(pos[4].vpip).toEqual({ n: 3, pct: null });
    expect(buildPlayerHudPositionRows([])).toBeNull();
    expect(buildPlayerHudToday(null, '2026-12-06')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The store: saved like the format profiles, kept across a restart and a day change
// ---------------------------------------------------------------------------------------------------------------

class FakeTable {
  rows = new Map<string, { rev: number; profile: unknown }>();
  writes: PlayerHudSaveRow[][] = [];
  missing = false;
  deps = {
    read: async (keys: string[]): Promise<PlayerHudStoredRow[]> => {
      if (this.missing) throw new Error(PLAYER_HUD_SCHEMA_MISSING);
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
  };
}

describe('the store', () => {
  let now = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    now = Date.UTC(2026, 11, 6, 18, 0); // noon in Chicago
  });
  afterEach(() => vi.useRealTimers());
  let tokens = 0;
  const make = (t: { format: FakeTable; versus: FakeTable; extra?: FakeTable }) => {
    const deps: PlayerHudFormatStoreDeps = {
      format: t.format.deps,
      versus: t.versus.deps,
      ...(t.extra ? { extra: t.extra.deps } : {}),
      now: () => now,
      token: () => `tok-${++tokens}`,
    };
    const s = new PlayerHudFormatStore(deps);
    s.setArmed(true);
    return s;
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it('counts in memory, writes nothing per hand, saves in batches and reads it back after a restart', async () => {
    const t = { format: new FakeTable(), versus: new FakeTable(), extra: new FakeTable() };
    const a = make(t);
    a.warm([U(3)], 'nlh', 'cash');
    await settle();
    for (let i = 1; i <= 3; i++) a.onAcceptedHand(fixtureRow(sixMax(i, now - 60_000 * (4 - i))));
    await settle();
    expect(t.extra.writes).toHaveLength(0);
    const pos = a.positionStats(U(3), 'nlh')!;
    expect(pos.find((r) => r.id === 'vpip@EP')).toMatchObject({ n: 3, hits: 3 });
    expect(a.todayStats(U(6), 'nlh')).toMatchObject({ hands: 3 });
    await a.persist();
    // one batched call for the position rows and one for the today rows
    expect(t.extra.writes).toHaveLength(2);
    expect(t.extra.writes.flat()).toHaveLength(12);
    expect(t.extra.rows.has('position|nlh|' + U(3))).toBe(true);
    expect((t.extra.rows.get('today|nlh|' + U(3))!.profile as { day: string }).day).toBe(
      '2026-12-06'
    );
    // the graceful stop of one process and the start of the next (an engine cutover)
    await a.flushForExit();
    const b = make(t);
    b.warm([U(3), U(6)], 'nlh', 'cash');
    await settle();
    expect(b.positionStats(U(3), 'nlh')!.find((r) => r.id === 'vpip@EP')).toMatchObject({ n: 3 });
    expect(b.todayStats(U(6), 'nlh')).toMatchObject({ hands: 3 });
    // a hand already counted and saved is not counted again
    b.onAcceptedHand(fixtureRow(sixMax(3, now - 60_000)));
    expect(b.todayStats(U(6), 'nlh')).toMatchObject({ hands: 3 });
  });

  it('a new Chicago day reads as zero, and its first hand replaces the stored row, one row per player', async () => {
    const t = { format: new FakeTable(), versus: new FakeTable(), extra: new FakeTable() };
    const a = make(t);
    a.onAcceptedHand(fixtureRow(sixMax(1, now)));
    await settle();
    await a.persist();
    now = Date.UTC(2026, 11, 7, 6, 30); // 00:30 on Dec 7 in Chicago
    expect(a.todayStats(U(6), 'nlh')).toMatchObject({ hands: 0 });
    expect(a.positionStats(U(6), 'nlh')!.find((r) => r.id === 'threeBet@BTN')).toMatchObject({
      n: 1,
    });
    a.onAcceptedHand(fixtureRow(sixMax(2, now)));
    expect(a.todayStats(U(6), 'nlh')).toMatchObject({ hands: 1 });
    await a.persist();
    const todayRows = [...t.extra.rows.keys()].filter((k) => k.startsWith('today|nlh|' + U(6)));
    expect(todayRows).toHaveLength(1);
    const stored = t.extra.rows.get(todayRows[0])!.profile as { day: string; hands: number };
    expect(stored).toMatchObject({ day: '2026-12-07', hands: 1 });
    expect((t.extra.rows.get('position|nlh|' + U(6))!.profile as { hands: number }).hands).toBe(2);
  });

  it('a refused save over another writer row of an earlier day replaces it; the same day merges', async () => {
    const t = { format: new FakeTable(), versus: new FakeTable(), extra: new FakeTable() };
    const a = make(t);
    const b = make(t);
    a.onAcceptedHand(fixtureRow(sixMax(1, now)));
    b.onAcceptedHand(fixtureRow(sixMax(2, now)));
    await settle();
    await a.persist();
    await b.persist(); // refused once, re-read, merged
    const k = 'today|nlh|' + U(6);
    expect(t.extra.rows.get(k)!.profile).toMatchObject({ day: '2026-12-06', hands: 2 });
    // b moves to the next day while a's stored row is of the day before
    now = Date.UTC(2026, 11, 7, 7, 0);
    a.onAcceptedHand(fixtureRow(sixMax(3, Date.UTC(2026, 11, 6, 23, 0)))); // a late hand of Dec 6
    await a.persist();
    b.onAcceptedHand(fixtureRow(sixMax(4, now)));
    await b.persist();
    expect(t.extra.rows.get(k)!.profile).toMatchObject({ day: '2026-12-07', hands: 1 });
  });

  it('without the migration installed it keeps nothing and never makes a save unclean', async () => {
    const t = { format: new FakeTable(), versus: new FakeTable(), extra: new FakeTable() };
    t.extra.missing = true;
    const alerts: boolean[] = [];
    const deps: PlayerHudFormatStoreDeps = {
      format: t.format.deps,
      versus: t.versus.deps,
      extra: t.extra.deps,
      now: () => now,
      alert: (f) => alerts.push(f),
    };
    const s = new PlayerHudFormatStore(deps);
    s.setArmed(true);
    for (let i = 1; i <= 3; i++) {
      s.onAcceptedHand(fixtureRow(sixMax(i, now)));
      await settle();
    }
    await s.persist();
    await s.persist();
    expect(s.positionStats(U(3), 'nlh')).toBeNull();
    expect(s.stats().positionUnsaved).toBe(0);
    expect(s.stats().todayUnsaved).toBe(0);
    expect(t.extra.writes).toHaveLength(0);
    expect(alerts.filter(Boolean)).toHaveLength(0);
    // the format profiles are saved as before
    expect(t.format.rows.size).toBeGreaterThan(0);
  });

  it('a store with no extra table behaves exactly as before', async () => {
    const t = { format: new FakeTable(), versus: new FakeTable() };
    const s = make(t);
    s.onAcceptedHand(fixtureRow(sixMax(1, now)));
    await settle();
    expect(s.positionStats(U(3), 'nlh')).toBeNull();
    expect(s.todayStats(U(3), 'nlh')).toBeNull();
    vi.advanceTimersByTime(PLAYER_HUD_PERSIST_MS);
    await settle();
    expect(t.format.rows.size).toBeGreaterThan(0);
  });

  it('T0 fixtures stay parseable', () => {
    expect(rec(sixMax(9, T0)).seats).toHaveLength(6);
  });
});
