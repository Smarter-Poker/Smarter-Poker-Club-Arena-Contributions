/**
 * THE SMARTER HUD, lane ENGINE-INTEGRATE (2026-12-03): the pieces the lanes built separately, working together.
 *
 *  - the format and versus adapter (PlayerHudFormatBuilder.ts): one source per statistic, one shrinkage rule;
 *  - usage metering and the durable trial count (PlayerHudUsageMeter.ts): no write per hand, batches on the format
 *    store's 30-minute timer and at the graceful stop, a trial that survives a restart;
 *  - versus retention (PlayerHudFormatStore.ts): a pair not seen for 90 days is forgotten;
 *  - the Lightning call site and the graceful stop: one guarded call each.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyHudProfile } from '../../engine/opponentHud/OpponentHudProfile.js';
import {
  buildPlayerHudCountStat,
  buildPlayerHudGroups,
  buildPlayerHudSeat,
  playerHudPlateIds,
} from './PlayerHudBuilder.js';
import { PLAYER_HUD_TRIAL_READ_RETRY_MS, PlayerHudEntitlement } from './PlayerHudEntitlement.js';
import {
  buildPlayerHudFormatGroups,
  buildPlayerHudFormatSeat,
  buildPlayerHudShortStackGroup,
  buildPlayerHudVersusGroup,
  playerHudFormatPlateIds,
} from './PlayerHudFormatBuilder.js';
import type { PlayerHudCountRow } from './PlayerHudFormatCounters.js';
import { fixtureRow, H, U } from './PlayerHudFormatFixtures.js';
import { playerHudFormatCountRows } from './PlayerHudFormatProfile.js';
import {
  PLAYER_HUD_PERSIST_MS,
  PLAYER_HUD_VERSUS_PRUNE_LIMIT,
  PLAYER_HUD_VERSUS_PRUNE_MS,
  PLAYER_HUD_VERSUS_RETENTION_MS,
  PlayerHudFormatStore,
  persistPlayerHudBeforeExit,
  playerHudAlsoPersist,
  playerHudOnAcceptedHand,
  setPlayerHudFormatStoreForTest,
  supabasePlayerHudDeps,
  type PlayerHudFormatStoreDeps,
  type PlayerHudSaveRow,
  type PlayerHudStoredRow,
} from './PlayerHudFormatStore.js';
import { setPlayerHudOptionForTest } from './PlayerHudOption.js';
import {
  PLAYER_HUD_TRIAL_FEATURE,
  PLAYER_HUD_USAGE_BATCH,
  PLAYER_HUD_USAGE_FEATURE,
  PLAYER_HUD_USAGE_FLUSH_MS,
  PLAYER_HUD_USAGE_SCHEMA_MISSING,
  PLAYER_HUD_USAGE_SCHEMA_PAUSE_MS,
  PlayerHudUsageMeter,
  playerHudUsageMonth,
  supabasePlayerHudUsageDeps,
  type PlayerHudUsageRow,
} from './PlayerHudUsageMeter.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_SRC = join(HERE, '..', '..');
const T0 = 1_800_000_000_000;
const DAY = 24 * 60 * 60_000;

/** vip_feature_usage_monthly as fn_player_hud_usage_add and fn_player_hud_trial_hands_used see it */
class FakeUsageDb {
  rows = new Map<string, number>();
  calls: PlayerHudUsageRow[][] = [];
  reads: string[] = [];
  /** 'fail': the next add throws and writes nothing; 'landed': it writes, then throws; 'missing': no function */
  nextAdd: 'ok' | 'fail' | 'landed' | 'missing' = 'ok';
  readFails = false;
  deps(now: () => number = () => Date.now()) {
    return {
      now,
      add: async (rows: PlayerHudUsageRow[]) => {
        this.calls.push(structuredClone(rows));
        const mode = this.nextAdd;
        if (mode !== 'missing') this.nextAdd = 'ok';
        if (mode === 'fail') throw new Error('player hud usage add failed');
        if (mode === 'missing') throw new Error(PLAYER_HUD_USAGE_SCHEMA_MISSING);
        for (const r of rows) {
          const k = `${r.user_id}|${r.feature}|${r.month}`;
          this.rows.set(k, (this.rows.get(k) ?? 0) + r.amount);
        }
        if (mode === 'landed') throw new Error('timeout after commit');
      },
      trialHandsUsed: async (userId: string) => {
        this.reads.push(userId);
        if (this.readFails) throw new Error('player hud trial read failed');
        let sum = 0;
        for (const [k, v] of this.rows)
          if (k.startsWith(`${userId}|${PLAYER_HUD_TRIAL_FEATURE}|`)) sum += v;
        return sum;
      },
    };
  }
  total(userId: string, feature: string): number {
    let sum = 0;
    for (const [k, v] of this.rows) if (k.startsWith(`${userId}|${feature}|`)) sum += v;
    return sum;
  }
}

class FakeTable {
  rows = new Map<string, { rev: number; profile: unknown }>();
  reads: string[][] = [];
  writes: PlayerHudSaveRow[][] = [];
  prunes: [number, number][] = [];
  pruneFails = false;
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
    prune: async (beforeMs: number, limit: number): Promise<number> => {
      this.prunes.push([beforeMs, limit]);
      if (this.pruneFails) throw new Error('player hud versus prune failed');
      let gone = 0;
      for (const [k, v] of this.rows)
        if ((v.profile as { wm: number }).wm < beforeMs && gone < limit) {
          this.rows.delete(k);
          gone += 1;
        }
      return gone;
    },
  };
}
const storeDeps = (format: FakeTable, versus: FakeTable): PlayerHudFormatStoreDeps => ({
  format: format.deps,
  versus: versus.deps,
  now: () => Date.now(),
});
const settle = () => vi.advanceTimersByTimeAsync(0);
const vk = (viewer: number, opponent: number) => `nlh|${U(viewer)}|${U(opponent)}`;
/** three-handed 50/100: the button shoves 8bb, the small blind folds, the big blind calls */
const shove = (id: number, at?: number) =>
  fixtureRow({
    id,
    at,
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
const row = (id: string, n: number, hits: number, label = id): PlayerHudCountRow => ({
  id,
  label,
  n,
  hits,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  setPlayerHudOptionForTest(null);
  setPlayerHudFormatStoreForTest(null);
  vi.useRealTimers();
});

describe('mid: the population middle a rate was judged against', () => {
  const profile = () => {
    const p = emptyHudProfile(U(1), 'nlh');
    p.hands = 400;
    p.recAt = T0;
    p.life = { 'pf.vpip': [400, 160], 'pf.pfr': [400, 80], 'f.betCk': [50, 20], 'f.rBet': [40, 4] };
    return p;
  };
  it('is the prior in percent to one decimal; null where the population has none', () => {
    const priors = { 'pf.vpip': [0.2537, 20] as [number, number] };
    const seat = buildPlayerHudSeat(profile(), priors, 'cash', T0);
    expect(seat.plate.map((s) => [s.id, s.mid])).toEqual([
      ['vpip', 25.4],
      ['pfr', null],
      ['threeBet', null],
      ['af', null],
    ]);
    // every statistic of every group carries the key, so a reader can tell "no figure" from "an older engine"
    for (const g of buildPlayerHudGroups(profile(), priors, 'cash', T0))
      for (const s of g.stats) expect('mid' in s, s.id).toBe(true);
  });
  it('a pooled statistic carries the k-weighted prior of its parts, and only when every part has one', () => {
    const pooled = {
      'f.betCk': [0.4, 20],
      't.betCk': [0.3, 20],
      'r.betCk': [0.2, 20],
      'f.rBet': [0.1, 20],
      't.rBet': [0.1, 20],
      'r.rBet': [0.1, 20],
    } as Record<string, [number, number]>;
    const af = (priors: Record<string, [number, number]>) =>
      buildPlayerHudSeat(profile(), priors, 'cash', T0).plate.find((s) => s.id === 'af')!;
    expect(af(pooled).mid).toBe(20);
    const { 'r.rBet': _gone, ...partial } = pooled;
    void _gone;
    expect(af(partial).mid).toBeNull();
    expect(af(partial).tone).toBeNull();
  });
});

describe('raw counts to a display statistic: one shrinkage rule', () => {
  it('with a population prior: the builder rule, the tone against the prior, mid set', () => {
    // (30 + 20 x 0.25) / (100 + 20) = 29.2
    expect(
      buildPlayerHudCountStat('vpip', 'VPIP', 100, 30, { 'pf.vpip': [0.25, 20] }, 'pf.vpip')
    ).toEqual({ id: 'vpip', label: 'VPIP', pct: 29.2, n: 100, tone: 'mid', trend: null, mid: 25 });
    // no opportunity: the prior itself, and no tone
    expect(
      buildPlayerHudCountStat('vpip', 'VPIP', 0, 0, { 'pf.vpip': [0.25, 20] }, 'pf.vpip')
    ).toMatchObject({ pct: 25, n: 0, tone: null, mid: 25 });
    // k is clamped exactly as the builder clamps it: [2, 400]
    expect(buildPlayerHudCountStat('x', 'X', 10, 10, { 'pf.vpip': [0.5, 0] }, 'pf.vpip').pct).toBe(
      91.7
    );
  });
  it('with no population prior: the raw rate beside its sample, tone and mid null, unknown at zero', () => {
    expect(buildPlayerHudCountStat('shove', 'Shove', 40, 10, {})).toEqual({
      id: 'shove',
      label: 'Shove',
      pct: 25,
      n: 40,
      tone: null,
      trend: null,
      mid: null,
    });
    expect(buildPlayerHudCountStat('shove', 'Shove', 0, 0, {})).toMatchObject({ pct: null, n: 0 });
    // a named prior the population does not hold is the same as none
    expect(buildPlayerHudCountStat('x', 'X', 40, 10, {}, 'pf.3bet')).toMatchObject({
      pct: 25,
      tone: null,
      mid: null,
    });
    // lane ENGINE-FIX: under 20 opportunities the raw rate is not printed; the sample still is
    expect(buildPlayerHudCountStat('x', 'X', 4, 1, {}, 'pf.3bet')).toMatchObject({
      pct: null,
      n: 4,
    });
    // counts are made sane: hits never above opportunities, nothing negative, nothing fractional
    expect(buildPlayerHudCountStat('x', 'X', 24, 90, {})).toMatchObject({ pct: 100, n: 24 });
    expect(buildPlayerHudCountStat('x', 'X', -3, Number.NaN, {})).toMatchObject({
      pct: null,
      n: 0,
    });
  });
});

describe('the format and versus adapter', () => {
  const profile = (family: 'nlh' | 'plo5' = 'nlh') => {
    const p = emptyHudProfile(U(1), family);
    p.hands = 1000;
    p.recAt = T0;
    p.life = {
      'pf.vpip': [1000, 300],
      'pf.pfr': [1000, 200],
      'pf.3bet': [300, 30],
      'pf.f3bet': [80, 40],
      'sd.wtsd': [400, 100],
    };
    return p;
  };
  const priors = {
    'pf.vpip': [0.25, 20],
    'pf.pfr': [0.18, 20],
    'pf.3bet': [0.08, 20],
    'pf.f3bet': [0.5, 20],
  } as Record<string, [number, number]>;

  it('cash is exactly the lifetime builder, whatever rows are passed', () => {
    const rows = [row('vpip', 500, 400), row('openShove', 50, 50)];
    expect(buildPlayerHudFormatSeat(profile(), priors, 'cash', T0, rows)).toEqual(
      buildPlayerHudSeat(profile(), priors, 'cash', T0)
    );
    expect(buildPlayerHudFormatGroups(profile(), priors, 'cash', T0, rows, null)).toEqual(
      buildPlayerHudGroups(profile(), priors, 'cash', T0)
    );
    expect(playerHudFormatPlateIds(playerHudPlateIds('nlh', 'cash'), 'cash')).toEqual([
      'vpip',
      'pfr',
      'threeBet',
      'af',
    ]);
  });

  it.each(['tournament', 'sng', 'satellite', 'spin'] as const)(
    '%s: VPIP, PFR, 3-Bet and the open-shove rate, in both game kinds',
    (format) => {
      for (const family of ['nlh', 'plo5'] as const) {
        const seat = buildPlayerHudFormatSeat(profile(family), priors, format, T0, null);
        expect(seat.plate.map((s) => s.id)).toEqual(['vpip', 'pfr', 'threeBet', 'shove']);
        expect(playerHudFormatPlateIds(playerHudPlateIds(family, format), format)).toEqual([
          'vpip',
          'pfr',
          'threeBet',
          'shove',
        ]);
      }
    }
  );

  it('NO DOUBLE COUNTING: the format counts are shrunk toward his own lifetime rate, never added to the lifetime counts', () => {
    const lifetime = buildPlayerHudSeat(profile(), priors, 'tournament', T0).plate;
    const seat = buildPlayerHudFormatSeat(profile(), priors, 'tournament', T0, [
      row('vpip', 200, 100),
      row('pfr', 0, 0),
      row('threeBet', 60, 4),
    ]);
    // his lifetime rate L = (300 + 5) / 1020 = 0.2990; (100 + 20 x 0.2990) / 220 = 48.2. The sample printed is his
    // 1,000 lifetime opportunities (the format's 200 are among them), never 1,200
    expect(seat.plate[0]).toMatchObject({ id: 'vpip', pct: 48.2, n: 1000, tone: 'high', mid: 25 });
    // no format evidence: the lifetime statistic object itself
    expect(seat.plate[1]).toEqual(lifetime[1]);
    expect(seat.plate[1].n).toBe(1000);
    // L = (30 + 1.6) / 320 = 0.0988; (4 + 20 x 0.0988) / 80 = 7.5
    expect(seat.plate[2]).toMatchObject({ id: 'threeBet', pct: 7.5, n: 300, tone: 'mid', mid: 8 });
    expect(seat.plate[0].label).toBe(lifetime[0].label);
    expect(seat.hands).toBe(1000);
  });

  it('REVIEW H2: a 5,000-hand player keeps his own rate on his first tournament hand, not the population average', () => {
    const p = emptyHudProfile(U(1), 'nlh');
    p.hands = 5000;
    p.recAt = T0;
    p.life = { 'pf.vpip': [5000, 2250], 'pf.pfr': [5000, 1500], 'pf.3bet': [1500, 150] };
    const lifetime = buildPlayerHudSeat(p, priors, 'cash', T0).plate[0];
    // his lifetime VPIP: (2250 + 5) / 5020 = 44.9
    expect(lifetime).toMatchObject({ pct: 44.9, n: 5000, tone: 'high' });
    // one tournament hand since the format profile began, in which he folded: the old rule printed
    // (0 + 20 x 0.25) / 21 = 23.8 (the population figure) under a "solid" meter
    const folded = buildPlayerHudFormatSeat(p, priors, 'tournament', T0, [row('vpip', 1, 0)]);
    expect(folded.plate[0]).toMatchObject({
      id: 'vpip',
      pct: 42.8,
      n: 5000,
      tone: 'high',
      mid: 25,
    });
    expect(folded).toMatchObject({ hands: 5000, confidence: 3 });
    // and one in which he played
    const played = buildPlayerHudFormatSeat(p, priors, 'tournament', T0, [row('vpip', 1, 1)]);
    expect(played.plate[0]).toMatchObject({ pct: 47.5, n: 5000 });
    // as his tournament sample grows the tournament figure takes over: 300 of 2,000 is 15%
    const many = buildPlayerHudFormatSeat(p, priors, 'tournament', T0, [row('vpip', 2000, 300)]);
    expect(many.plate[0]).toMatchObject({ pct: 15.3, n: 5000, tone: 'low' });
    // with NO population priors loaded: his raw lifetime rate is the anchor (0.45), never 0% or 100% from one hand
    const bare = buildPlayerHudFormatSeat(p, {}, 'tournament', T0, [row('vpip', 1, 1)]);
    expect(bare.plate[0]).toMatchObject({ pct: 47.6, n: 5000, tone: null, mid: null });
    // a brand-new player with one tournament hand and no priors: no rate at all, and his one opportunity shown
    const fresh = emptyHudProfile(U(2), 'nlh');
    fresh.hands = 1;
    fresh.recAt = T0;
    fresh.life = { 'pf.vpip': [1, 1] };
    const first = buildPlayerHudFormatSeat(fresh, {}, 'tournament', T0, [row('vpip', 1, 1)]);
    expect(first.plate[0]).toMatchObject({ pct: null, n: 1 });
  });

  it('reads the rows the format profile really prints, whole and split for a spin', () => {
    const p = {
      v: 1 as const,
      hands: 3,
      wm: T0,
      ids: [],
      user: U(1),
      family: 'nlh' as const,
      format: 'spin' as const,
      c: {
        vpip: [3, 3],
        'vpip#3h': [2, 2],
        'vpip#hu': [1, 1],
        openShove: [3, 2],
        'openShove#3h': [2, 1],
        'openShove#hu': [1, 1],
        'openShove@b10': [2, 2],
        'openShove@b10#hu': [1, 1],
      } as Record<string, [number, number]>,
    };
    const all = buildPlayerHudShortStackGroup(playerHudFormatCountRows(p))!;
    // three hands: every count is under the floor of 20, so each row carries its sample and no rate
    expect(all.stats.map((s) => [s.id, s.label, s.pct, s.n])).toEqual([
      ['shove', 'Open Shove', null, 3],
      ['shoveUnder10', 'Open Shove Under 10 BB', null, 2],
      ['callShove', 'Call Shove', null, 0],
      ['restealShove', 'Resteal Shove', null, 0],
      ['foldBbToRaise', 'Fold BB To Raise', null, 0],
    ]);
    const hu = buildPlayerHudShortStackGroup(playerHudFormatCountRows(p, 'hu'))!;
    expect(hu.stats.slice(0, 2).map((s) => [s.id, s.pct, s.n])).toEqual([
      ['shove', null, 1],
      ['shoveUnder10', null, 1],
    ]);
    const three = buildPlayerHudShortStackGroup(playerHudFormatCountRows(p, '3h'))!;
    expect(three.stats.map((s) => [s.id, s.pct, s.n])[0]).toEqual(['shove', null, 2]);
    // from 20 opportunities the split's own rate prints
    const busy = { ...p, c: { ...p.c, 'openShove#hu': [40, 30] as [number, number] } };
    expect(
      buildPlayerHudShortStackGroup(playerHudFormatCountRows(busy, 'hu'))!.stats[0]
    ).toMatchObject({ id: 'shove', pct: 75, n: 40 });
    // every band id the adapter can print
    const bands = playerHudFormatCountRows({
      ...p,
      c: Object.fromEntries(
        ['b10', 'b15', 'b25', 'b40', 'b40p'].map((b) => [`callShove@${b}`, [1, 0]])
      ) as Record<string, [number, number]>,
    });
    expect(
      buildPlayerHudShortStackGroup(
        bands.map((r) => (r.id === 'callShove' ? { ...r, n: 5 } : r))
      )!.stats.map((s) => s.id)
    ).toEqual([
      'shove',
      'callShove',
      'callShoveUnder10',
      'callShove10To15',
      'callShove15To25',
      'callShove25To40',
      'callShove40Plus',
      'restealShove',
      'foldBbToRaise',
    ]);
  });

  it('Short Stack and Versus You are left out when there is nothing behind them', () => {
    expect(buildPlayerHudShortStackGroup(null)).toBeNull();
    expect(buildPlayerHudShortStackGroup([])).toBeNull();
    expect(buildPlayerHudShortStackGroup([row('vpip', 10, 5), row('openShove', 0, 0)])).toBeNull();
    expect(buildPlayerHudVersusGroup(null, priors)).toBeNull();
    expect(buildPlayerHudVersusGroup([row('vs.threeBet', 4, 1)], priors)).toBeNull();
    expect(
      buildPlayerHudVersusGroup([row('vs.hands', 0, 0), row('vs.cbet', 4, 1)], priors)
    ).toBeNull();
    // rows that are not rows are ignored, never thrown on
    const junk = [null, 7, { id: 'vs.hands', n: 'x', hits: 0 }] as unknown as PlayerHudCountRow[];
    expect(buildPlayerHudVersusGroup(junk, priors)).toBeNull();
    expect(buildPlayerHudFormatSeat(profile(), priors, 'sng', T0, junk).plate).toHaveLength(4);
  });

  it('the popup order: Preflop, Short Stack, the lifetime groups, Versus You last', () => {
    const groups = buildPlayerHudFormatGroups(
      profile(),
      priors,
      'spin',
      T0,
      [row('foldTo3Bet', 10, 9, 'Fold To 3-Bet'), row('openShove', 4, 1, 'Open Shove')],
      [row('vs.hands', 12, 5, 'Hands Together'), row('vs.foldTo3Bet', 6, 3, 'Fold To Your 3-Bet')]
    );
    expect(groups.map((g) => g.id)).toEqual([
      'preflop',
      'shortStack',
      'postflop',
      'showdown',
      'versusYou',
    ]);
    // his lifetime rate is (40 + 10) / 100 = 0.50; (9 + 20 x 0.50) / 30 = 63.3 against the population's 50. The
    // popup label stays the builder's and the sample is his 80 lifetime opportunities
    expect(groups[0].stats.find((s) => s.id === 'foldTo3Bet')).toMatchObject({
      label: 'Fold To 3-Bet',
      pct: 63.3,
      n: 80,
      tone: 'high',
      mid: 50,
    });
    // (3 + 10) / 26 = 50.0
    expect(groups[4].stats).toEqual([
      {
        id: 'vsHands',
        label: 'Hands Together',
        pct: null,
        n: 12,
        tone: null,
        trend: null,
        mid: null,
      },
      {
        id: 'vsFoldTo3Bet',
        label: 'Fold To Your 3-Bet',
        pct: 50,
        n: 6,
        tone: 'mid',
        trend: null,
        mid: 50,
      },
    ]);
  });
});

describe('usage metering: no write per hand', () => {
  it('a thousand metered hands write nothing until the short usage timer, then one batch', async () => {
    const db = new FakeUsageDb();
    const meter = new PlayerHudUsageMeter(db.deps());
    const entitlement = new PlayerHudEntitlement({
      now: () => Date.now(),
      readMembership: async () => ({ is_vip: true, vip_tier: 'lifetime' }),
      meterUsage: (userId) => meter.add(userId, PLAYER_HUD_USAGE_FEATURE, 1),
    });
    const store = new PlayerHudFormatStore(storeDeps(new FakeTable(), new FakeTable()));
    store.setArmed(true);
    store.alsoPersist(() => meter.flush());
    entitlement.noteServed(U(1), 'vip');
    entitlement.noteServed(U(2), 'vip');
    for (let hand = 1; hand <= 1000; hand++) {
      // U(1) is dealt every hand; U(2) every fourth; the same hand reported again is the same hand
      const dealt = hand % 4 === 0 ? [U(1), U(2)] : [U(1), U(3)];
      entitlement.onAcceptedHand(`hand-${hand}`, dealt);
      entitlement.onAcceptedHand(`hand-${hand}`, dealt);
    }
    expect(PLAYER_HUD_USAGE_FLUSH_MS).toBe(5 * 60_000);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_USAGE_FLUSH_MS - 1000);
    expect(db.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    const month = playerHudUsageMonth(T0);
    expect(db.calls).toEqual([
      [
        { user_id: U(1), feature: PLAYER_HUD_USAGE_FEATURE, month, amount: 1000 },
        { user_id: U(2), feature: PLAYER_HUD_USAGE_FEATURE, month, amount: 250 },
      ],
    ]);
    // nothing new: the next intervals, the 30-minute save included, write nothing
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(db.calls).toHaveLength(1);
    expect(meter.stats()).toMatchObject({ noted: 1250, saved: 1250, pending: 0 });
    store.setArmed(false);
    await settle();
  });

  it('batches of at most 200 rows, and a month boundary is its own row', async () => {
    const db = new FakeUsageDb();
    const meter = new PlayerHudUsageMeter(db.deps());
    for (let n = 1; n <= 450; n++) meter.add(U(n), PLAYER_HUD_USAGE_FEATURE, 2);
    expect(await meter.flush()).toBe(true);
    expect(db.calls.map((c) => c.length)).toEqual([PLAYER_HUD_USAGE_BATCH, 200, 50]);
    expect(PLAYER_HUD_USAGE_BATCH).toBe(200);
    vi.setSystemTime(Date.UTC(2027, 0, 31, 23, 59, 59));
    meter.add(U(1), PLAYER_HUD_TRIAL_FEATURE);
    vi.setSystemTime(Date.UTC(2027, 1, 1, 0, 0, 1));
    meter.add(U(1), PLAYER_HUD_TRIAL_FEATURE);
    await meter.flush();
    expect(db.calls.at(-1)).toEqual([
      { user_id: U(1), feature: PLAYER_HUD_TRIAL_FEATURE, month: '2027-01', amount: 1 },
      { user_id: U(1), feature: PLAYER_HUD_TRIAL_FEATURE, month: '2027-02', amount: 1 },
    ]);
  });

  it('a save that failed is sent again; one with an unknown outcome may count high, never low', async () => {
    const db = new FakeUsageDb();
    const meter = new PlayerHudUsageMeter(db.deps());
    meter.add(U(1), PLAYER_HUD_TRIAL_FEATURE, 5);
    db.nextAdd = 'fail';
    expect(await meter.flush()).toBe(false);
    expect(db.total(U(1), PLAYER_HUD_TRIAL_FEATURE)).toBe(0);
    expect(await meter.flush()).toBe(true);
    expect(db.total(U(1), PLAYER_HUD_TRIAL_FEATURE)).toBe(5);
    meter.add(U(1), PLAYER_HUD_TRIAL_FEATURE, 2);
    db.nextAdd = 'landed';
    expect(await meter.flush()).toBe(false);
    expect(await meter.flush()).toBe(true);
    expect(db.total(U(1), PLAYER_HUD_TRIAL_FEATURE)).toBeGreaterThanOrEqual(7);
  });

  it('REVIEW L7: a row the usage table refuses is skipped alone, never re-sent for ever, and the save is NOT clean', async () => {
    const db = new FakeUsageDb();
    const base = db.deps();
    const sent: number[] = [];
    // the database function adds every row but one (a viewer who no longer exists) and answers the count
    const meter = new PlayerHudUsageMeter({
      ...base,
      add: async (rows, _signal) => {
        sent.push(rows.length);
        const kept = rows.filter((r) => r.user_id !== U(3));
        await base.add(kept);
        return kept.length;
      },
    });
    meter.add(U(1), PLAYER_HUD_TRIAL_FEATURE, 4);
    meter.add(U(3), PLAYER_HUD_TRIAL_FEATURE, 2);
    meter.add(U(2), PLAYER_HUD_USAGE_FEATURE, 9);
    // not clean: the format store counts it as a failing save and raises its alert if it goes on
    expect(await meter.flush()).toBe(false);
    expect(db.total(U(1), PLAYER_HUD_TRIAL_FEATURE)).toBe(4);
    expect(db.total(U(2), PLAYER_HUD_USAGE_FEATURE)).toBe(9);
    expect(meter.stats()).toMatchObject({ skipped: 1, pending: 0, saveFailed: 0 });
    // the batch is not sent again: nothing is added twice and the refused row does not block the next save
    expect(await meter.flush()).toBe(true);
    expect(sent).toEqual([3]);
    expect(db.total(U(1), PLAYER_HUD_TRIAL_FEATURE)).toBe(4);
    // the production wrapper hands the function's count back
    const deps = supabasePlayerHudUsageDeps({
      rpc: () => ({ abortSignal: async () => ({ data: 2, error: null }) }),
    });
    expect(
      await deps.add(
        [{ user_id: U(1), feature: 'player_hud', month: '2026-12', amount: 1 }],
        new AbortController().signal
      )
    ).toBe(2);
  });

  it('the functions not installed: one call says so, nothing is sent for ten minutes, nothing is lost', async () => {
    const db = new FakeUsageDb();
    const meter = new PlayerHudUsageMeter(db.deps());
    for (let n = 1; n <= 450; n++) meter.add(U(n), PLAYER_HUD_USAGE_FEATURE);
    db.nextAdd = 'missing';
    expect(await meter.flush()).toBe(false);
    expect(db.calls).toHaveLength(1);
    expect(await meter.flush()).toBe(false);
    expect(db.calls).toHaveLength(1);
    expect(meter.stats().pending).toBe(450);
    db.nextAdd = 'ok';
    vi.setSystemTime(T0 + PLAYER_HUD_USAGE_SCHEMA_PAUSE_MS);
    expect(await meter.flush()).toBe(true);
    expect(db.rows.size).toBe(450);
  });

  it('a viewer id that is not a uuid, a zero or a fraction is not metered, and nothing throws', () => {
    const meter = new PlayerHudUsageMeter(new FakeUsageDb().deps());
    meter.add('me', PLAYER_HUD_USAGE_FEATURE);
    meter.add(U(1), PLAYER_HUD_USAGE_FEATURE, 0);
    meter.add(U(1), PLAYER_HUD_USAGE_FEATURE, 1.5);
    meter.add(undefined as unknown as string, PLAYER_HUD_USAGE_FEATURE);
    expect(meter.stats()).toMatchObject({ noted: 0, pending: 0 });
  });

  it('a save step that rejects never stops the profiles, the other steps or the graceful stop', async () => {
    const format = new FakeTable();
    const store = new PlayerHudFormatStore(storeDeps(format, new FakeTable()));
    setPlayerHudFormatStoreForTest(store);
    setPlayerHudOptionForTest(true);
    store.setArmed(true);
    const ran: string[] = [];
    const bad = async () => {
      ran.push('bad');
      throw new Error('boom');
    };
    playerHudAlsoPersist(bad);
    playerHudAlsoPersist(bad);
    playerHudAlsoPersist(async () => void ran.push('good'));
    store.onAcceptedHand(shove(1));
    await settle();
    await expect(persistPlayerHudBeforeExit()).resolves.toBeUndefined();
    expect(ran).toEqual(['bad', 'good']);
    expect(format.rows.size).toBe(3);
    expect(store.stats().errors).toBe(1);
  });

  it('option off: registering a save step creates nothing and the graceful stop does no work', async () => {
    setPlayerHudOptionForTest(false);
    const step = vi.fn(async () => undefined);
    playerHudAlsoPersist(step);
    await persistPlayerHudBeforeExit();
    expect(step).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the production dependencies call the two functions and never hand back an error as data', async () => {
    const calls: unknown[] = [];
    let answer: { data: unknown; error: { code?: string; message?: string } | null } = {
      data: 2,
      error: null,
    };
    const client = {
      rpc: (name: string, args: unknown) => ({
        abortSignal: async () => {
          calls.push([name, args]);
          return answer;
        },
      }),
    };
    const deps = supabasePlayerHudUsageDeps(client);
    const signal = new AbortController().signal;
    const rows: PlayerHudUsageRow[] = [
      { user_id: U(1), feature: 'player_hud', month: '2026-12', amount: 3 },
    ];
    await deps.add(rows, signal);
    answer = { data: 37, error: null };
    expect(await deps.trialHandsUsed(U(1), signal)).toBe(37);
    expect(calls).toEqual([
      ['fn_player_hud_usage_add', { p_rows: rows }],
      ['fn_player_hud_trial_hands_used', { p_user_id: U(1) }],
    ]);
    answer = { data: null, error: null };
    expect(await deps.trialHandsUsed(U(1), signal)).toBe(0);
    answer = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    await expect(deps.add(rows, signal)).rejects.toThrow(PLAYER_HUD_USAGE_SCHEMA_MISSING);
    await expect(deps.trialHandsUsed(U(1), signal)).rejects.toThrow('player hud trial read failed');
    answer = { data: null, error: { code: '57014', message: 'canceling statement' } };
    await expect(deps.add(rows, signal)).rejects.toThrow('player hud usage add failed');
  });
});

let handSeq = 0;
describe('the trial survives an engine restart', () => {
  /** one engine process: its own meter, its own entitlement, the shared database */
  const engine = (db: FakeUsageDb) => {
    const meter = new PlayerHudUsageMeter(db.deps());
    const entitlement = new PlayerHudEntitlement({
      now: () => Date.now(),
      readMembership: async () => ({ is_vip: false }),
      trialPersistence: meter.trialPersistence(),
    });
    /** he is served on trial and dealt `hands` accepted hands */
    const play = async (hands: number, from: number) => {
      for (let h = from; h < from + hands; h++) {
        const d = await entitlement.access(U(1));
        if (d.access !== 'trial') return d;
        entitlement.noteServed(U(1), 'trial');
        entitlement.onAcceptedHand(`hand-${++handSeq}`, [U(1), U(2)]);
      }
      return entitlement.access(U(1));
    };
    return { meter, entitlement, play };
  };

  it('a graceful stop, then a new process: the count goes on from where it was, and locks at 100', async () => {
    const db = new FakeUsageDb();
    const first = engine(db);
    expect(await first.play(60, 1)).toEqual({ access: 'trial', trialHandsLeft: 40 });
    // no write per hand
    expect(db.calls).toEqual([]);
    // the graceful stop saves through the format store
    const store = new PlayerHudFormatStore(storeDeps(new FakeTable(), new FakeTable()));
    setPlayerHudFormatStoreForTest(store);
    setPlayerHudOptionForTest(true);
    store.setArmed(true);
    playerHudAlsoPersist(() => first.meter.flush());
    await persistPlayerHudBeforeExit();
    expect(db.total(U(1), PLAYER_HUD_TRIAL_FEATURE)).toBe(60);

    // the restart: nothing of the first process is left but the database
    const second = engine(db);
    expect(await second.entitlement.access(U(1))).toEqual({ access: 'trial', trialHandsLeft: 40 });
    expect(await second.play(40, 1)).toEqual({ access: 'locked' });
    expect(second.entitlement.trialHandsUsed(U(1))).toBe(100);
    await second.meter.flush();
    expect(db.total(U(1), PLAYER_HUD_TRIAL_FEATURE)).toBe(100);

    // and a third process, in a later month: still locked, the total is the sum across months
    vi.setSystemTime(T0 + 45 * DAY);
    const third = engine(db);
    expect(await third.entitlement.access(U(1))).toEqual({ access: 'locked' });
    expect(db.reads).toEqual([U(1), U(1), U(1)]);
  });

  it('the stored count is read once per viewer per process, and unsaved hands are never lost to a late read', async () => {
    const db = new FakeUsageDb();
    db.rows.set(`${U(1)}|${PLAYER_HUD_TRIAL_FEATURE}|2026-11`, 30);
    db.rows.set(`${U(1)}|${PLAYER_HUD_TRIAL_FEATURE}|2026-12`, 20);
    db.rows.set(`${U(1)}|${PLAYER_HUD_USAGE_FEATURE}|2026-12`, 999);
    db.rows.set(`${U(2)}|${PLAYER_HUD_TRIAL_FEATURE}|2026-12`, 99);
    const e = engine(db);
    expect(await e.play(10, 1)).toEqual({ access: 'trial', trialHandsLeft: 40 });
    expect(db.reads).toEqual([U(1)]);
    // a read by the same process while ten hands are unsaved answers the stored fifty plus the ten
    expect(await e.meter.trialPersistence().read(U(1))).toBe(60);
    await e.meter.flush();
    expect(await e.meter.trialPersistence().read(U(1))).toBe(60);
  });

  it('while the stored count cannot be read the viewer is locked, not handed a fresh hundred', async () => {
    const db = new FakeUsageDb();
    db.rows.set(`${U(1)}|${PLAYER_HUD_TRIAL_FEATURE}|2026-12`, 100);
    db.readFails = true;
    const e = engine(db);
    expect(await e.entitlement.access(U(1))).toEqual({ access: 'locked' });
    // asked again only after the pause
    expect(await e.entitlement.access(U(1))).toEqual({ access: 'locked' });
    expect(db.reads).toHaveLength(1);
    vi.setSystemTime(T0 + PLAYER_HUD_TRIAL_READ_RETRY_MS);
    db.readFails = false;
    expect(await e.entitlement.access(U(1))).toEqual({ access: 'locked' });
    expect(db.reads).toHaveLength(2);
    // a viewer with hands left is served once the read succeeds
    db.readFails = true;
    expect(await e.entitlement.access(U(3))).toEqual({ access: 'locked' });
    vi.setSystemTime(T0 + 2 * PLAYER_HUD_TRIAL_READ_RETRY_MS);
    db.readFails = false;
    expect(await e.entitlement.access(U(3))).toEqual({ access: 'trial', trialHandsLeft: 100 });
  });

  it('two requests at once make one read', async () => {
    const db = new FakeUsageDb();
    const e = engine(db);
    await Promise.all([e.entitlement.access(U(1)), e.entitlement.access(U(1))]);
    expect(db.reads).toEqual([U(1)]);
  });

  it('a member is never asked for a trial count', async () => {
    const db = new FakeUsageDb();
    const meter = new PlayerHudUsageMeter(db.deps());
    const entitlement = new PlayerHudEntitlement({
      now: () => Date.now(),
      readMembership: async () => ({ is_vip: true, vip_tier: 'lifetime' }),
      trialPersistence: meter.trialPersistence(),
    });
    expect(await entitlement.access(U(1))).toEqual({ access: 'vip' });
    expect(db.reads).toEqual([]);
  });
});

describe('versus retention: a pair not seen for 90 days is forgotten', () => {
  const stored = (viewer: number, opponent: number, wm: number, hands = 7) => ({
    rev: 4,
    profile: {
      v: 1,
      hands,
      wm,
      ids: [],
      c: { hands: [hands, 2] },
      viewer: U(viewer),
      opponent: U(opponent),
      family: 'nlh',
    },
  });

  it('the rule is 90 days, pruned at most every six hours, 500 rows a call', () => {
    expect([
      PLAYER_HUD_VERSUS_RETENTION_MS,
      PLAYER_HUD_VERSUS_PRUNE_MS,
      PLAYER_HUD_VERSUS_PRUNE_LIMIT,
    ]).toEqual([90 * DAY, 6 * 60 * 60_000, 500]);
  });

  it('a stored pair older than the retention is not read into memory; a newer one is', async () => {
    const versus = new FakeTable();
    versus.rows.set(vk(3, 1), stored(3, 1, T0 - 91 * DAY));
    versus.rows.set(vk(3, 2), stored(3, 2, T0 - 89 * DAY));
    const store = new PlayerHudFormatStore(storeDeps(new FakeTable(), versus));
    store.setArmed(true);
    store.setEntitled((u) => u === U(3));
    store.warm([U(1), U(2), U(3)], 'nlh', 'cash', [U(3)]);
    await settle();
    const hands = (opponent: number) =>
      store.versusStats(U(3), U(opponent), 'nlh')!.find((r) => r.id === 'vs.hands')!.n;
    expect(hands(1)).toBe(0);
    expect(hands(2)).toBe(7);
    expect(store.stats().versusExpired).toBe(1);
    // the next hand starts the forgotten pair again and its save replaces the stored row whole
    store.onAcceptedHand(shove(1, T0));
    await settle();
    expect(hands(1)).toBe(1);
    expect(hands(2)).toBe(8);
    await store.persist();
    expect((versus.rows.get(vk(3, 1))!.profile as { hands: number }).hands).toBe(1);
    expect(versus.rows.get(vk(3, 1))!.rev).toBe(5);
    expect((versus.rows.get(vk(3, 2))!.profile as { hands: number }).hands).toBe(8);
    store.setArmed(false);
    await settle();
  });

  it('at save time the database is asked to delete forgotten pairs: once every six hours, with the 90 day cutoff', async () => {
    const versus = new FakeTable();
    const format = new FakeTable();
    for (let n = 10; n < 20; n++) versus.rows.set(vk(3, n), stored(3, n, T0 - 200 * DAY));
    versus.rows.set(vk(3, 2), stored(3, 2, T0 - 10 * DAY));
    const store = new PlayerHudFormatStore(storeDeps(format, versus));
    store.setArmed(true);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(versus.prunes).toEqual([[T0 + PLAYER_HUD_PERSIST_MS - 90 * DAY, 500]]);
    expect([...versus.rows.keys()]).toEqual([vk(3, 2)]);
    expect(store.stats().versusPruned).toBe(10);
    // eleven more half hours: still inside six hours of the first
    await vi.advanceTimersByTimeAsync(11 * PLAYER_HUD_PERSIST_MS);
    expect(versus.prunes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(PLAYER_HUD_PERSIST_MS);
    expect(versus.prunes).toHaveLength(2);
    // the format table is never asked to forget anyone
    expect(format.prunes).toEqual([]);
    store.setArmed(false);
    await settle();
  });

  it('a pair this process holds with a new hand outlives the delete of its old stored row', async () => {
    const versus = new FakeTable();
    versus.rows.set(vk(3, 1), stored(3, 1, T0 - 80 * DAY));
    const store = new PlayerHudFormatStore(storeDeps(new FakeTable(), versus));
    store.setArmed(true);
    store.setEntitled((u) => u === U(3));
    store.warm([U(1), U(3)], 'nlh', 'cash', [U(3)]);
    await settle();
    // eleven days pass with no save; another process deletes the row as forgotten; then they play again
    vi.setSystemTime(T0 + 11 * DAY);
    versus.rows.delete(vk(3, 1));
    store.onAcceptedHand(shove(2, T0 + 11 * DAY));
    await settle();
    await store.persist();
    expect((versus.rows.get(vk(3, 1))!.profile as { hands: number }).hands).toBe(8);
    store.setArmed(false);
    await settle();
  });

  it('a failed delete is not an error and is asked again after the pause; memory lets go of forgotten pairs', async () => {
    const versus = new FakeTable();
    versus.rows.set(vk(3, 1), stored(3, 1, T0 - 89 * DAY));
    versus.pruneFails = true;
    const store = new PlayerHudFormatStore(storeDeps(new FakeTable(), versus));
    store.setArmed(true);
    store.setEntitled((u) => u === U(3));
    store.warm([U(1), U(3)], 'nlh', 'cash', [U(3)]);
    await settle();
    expect(store.stats().versusProfiles).toBe(1);
    await store.persist();
    expect(store.stats().errors).toBe(0);
    expect(store.stats().versusProfiles).toBe(1);
    // two days on the pair is past the retention: the next prune drops it from memory too
    vi.setSystemTime(T0 + 2 * DAY);
    await store.persist();
    expect(versus.prunes).toHaveLength(2);
    expect(store.stats().versusProfiles).toBe(0);
    store.setArmed(false);
    await settle();
  });

  it('with no prune dependency the store works as before', async () => {
    const versus = new FakeTable();
    const { prune: _unused, ...noPrune } = versus.deps;
    void _unused;
    const store = new PlayerHudFormatStore({
      format: new FakeTable().deps,
      versus: noPrune,
      now: () => Date.now(),
    });
    store.setArmed(true);
    store.onAcceptedHand(shove(1));
    await settle();
    await store.persist();
    expect(store.stats().errors).toBe(0);
    store.setArmed(false);
    await settle();
  });

  it('the production prune calls its function on the versus table only', async () => {
    const calls: unknown[] = [];
    const client = {
      rpc: (name: string, args: unknown) => ({
        abortSignal: async () => {
          calls.push([name, args]);
          return { data: 12, error: null };
        },
      }),
      from: () => ({}),
    };
    const deps = supabasePlayerHudDeps(client);
    expect(deps.format.prune).toBeUndefined();
    expect(await deps.versus.prune!(T0 - 90 * DAY + 0.7, 500, new AbortController().signal)).toBe(
      12
    );
    expect(calls).toEqual([
      ['fn_player_hud_versus_profiles_prune', { p_before_ms: T0 - 90 * DAY, p_limit: 500 }],
    ]);
  });
});

describe('Lightning hands and the graceful stop', () => {
  /** the row LightningHandHost.handRow builds: no id and no created_at (the settlement answers the id) */
  const lightningRow = () => {
    const { id: _id, created_at: _at, ...rest } = shove(1);
    void _id;
    void _at;
    return { ...rest, table_id: 'host', hand_number: 1, started_at: rest.ended_at };
  };

  it('the row shape matches what the recorder expects: counted once, at the time of its own ended_at', async () => {
    const store = new PlayerHudFormatStore(storeDeps(new FakeTable(), new FakeTable()));
    setPlayerHudFormatStoreForTest(store);
    setPlayerHudOptionForTest(true);
    store.setArmed(true);
    const row = lightningRow();
    expect('id' in row || 'created_at' in row).toBe(false);
    playerHudOnAcceptedHand(row, H(1));
    // delivered twice (a settlement answered again): refused by its id
    playerHudOnAcceptedHand(row, H(1));
    await settle();
    expect(store.stats()).toMatchObject({ hands: 2, refusedRows: 0 });
    const p = store.formatProfile(U(1), 'nlh', 'cash')!;
    expect(p.hands).toBe(1);
    expect(p.wm).toBe(Date.parse((row as { ended_at?: unknown }).ended_at as string));
    expect(p.wm).toBe(T0 + 60_000);
    // the row itself was not written to
    expect('id' in row || 'created_at' in row).toBe(false);
    store.setArmed(false);
    await settle();
  });

  it('wires both authenticated opponent routes to the directed observation cache and its service-only database adapter', () => {
    const handler = readFileSync(join(SERVER_SRC, 'handlers', 'playerHud.ts'), 'utf8');
    expect(handler).toContain('observedProfile: formatStore.observedProfile');
    expect(handler).toContain('admitObservedHand: formatStore.admitPlayerHudObservedHand');
    const store = readFileSync(
      join(SERVER_SRC, 'services', 'playerHud', 'PlayerHudFormatStore.ts'),
      'utf8'
    );
    expect(store).toContain("observed: table('observed')");
  });
  it('the Lightning call site: one guarded call, after the settlement answered, never awaited', () => {
    const source = readFileSync(join(SERVER_SRC, 'lightning', 'LightningHandBackend.ts'), 'utf8');
    expect(source.match(/playerHudOnAcceptedHand\(/g)).toHaveLength(1);
    expect(source).toContain(
      "import { playerHudOnAcceptedHand } from '../services/playerHud/PlayerHudFormatStore.js';"
    );
    expect(source).toMatch(
      /try \{\s*playerHudOnAcceptedHand\(\s*a\.handRow,\s*id,\s*undefined,\s*\(\) =>[\s\S]*?a\.anonymous === false \? a\.results\.map\(\(r\) => r\.playerId\) : undefined[\s\S]*?a\.handId\s*\);\s*\} catch \{/
    );
    expect(source).not.toMatch(/await\s+playerHudOnAcceptedHand/);
    const at = source.indexOf('playerHudOnAcceptedHand(');
    expect(at).toBeGreaterThan(source.indexOf("okCall('fn_lightning_settle_hand'"));
    expect(at).toBeGreaterThan(source.indexOf('opponentHudOnAcceptedHand({ ...a.handRow, id });'));
    expect(at).toBeLessThan(source.indexOf('async postCommit('));
  });

  it('option off: the Lightning call reads nothing of the row and cannot throw; nor can a row that is no object', () => {
    setPlayerHudOptionForTest(false);
    const store = new PlayerHudFormatStore(storeDeps(new FakeTable(), new FakeTable()));
    setPlayerHudFormatStoreForTest(store);
    const reads: string[] = [];
    const trap = new Proxy(lightningRow(), {
      get(target, key, receiver) {
        reads.push(String(key));
        return Reflect.get(target, key, receiver);
      },
      ownKeys() {
        throw new Error('the row was copied');
      },
    });
    expect(() => playerHudOnAcceptedHand(trap, H(1))).not.toThrow();
    expect(reads).toEqual([]);
    expect(store.stats().hands).toBe(0);
    setPlayerHudOptionForTest(true);
    store.setArmed(true);
    for (const bad of [null, undefined, 7, 'row'])
      expect(() => playerHudOnAcceptedHand(bad as unknown as object, H(2))).not.toThrow();
    const thrower = new Proxy(
      {},
      {
        get() {
          throw new Error('boom');
        },
      }
    );
    expect(() => playerHudOnAcceptedHand(thrower, H(3))).not.toThrow();
    store.setArmed(false);
  });

  it('the graceful stop saves the player HUD beside the lifetime profiles, and can never reject', async () => {
    const source = readFileSync(join(SERVER_SRC, 'index.ts'), 'utf8');
    expect(source.match(/await persistPlayerHudBeforeExit\(\);/g)).toHaveLength(1);
    expect(source).toContain(
      "import { persistPlayerHudBeforeExit } from './services/playerHud/PlayerHudFormatStore.js';"
    );
    const lifetime = source.indexOf('await persistOpponentHudBeforeExit();');
    const mine = source.indexOf('await persistPlayerHudBeforeExit();');
    expect(mine).toBeGreaterThan(lifetime);
    expect(mine).toBeLessThan(source.indexOf('await persistEngineAlertsBeforeExit();'));
    // a store whose stop throws, and one that never answers: the stop still resolves, inside its deadline
    setPlayerHudOptionForTest(true);
    setPlayerHudFormatStoreForTest({
      armed: () => true,
      flushForExit: async () => {
        throw new Error('boom');
      },
    } as unknown as PlayerHudFormatStore);
    await expect(persistPlayerHudBeforeExit()).resolves.toBeUndefined();
    setPlayerHudFormatStoreForTest({
      armed: () => true,
      flushForExit: () => new Promise<void>(() => undefined),
    } as unknown as PlayerHudFormatStore);
    const stop = persistPlayerHudBeforeExit(500);
    await vi.advanceTimersByTimeAsync(500);
    await expect(stop).resolves.toBeUndefined();
  });
});
