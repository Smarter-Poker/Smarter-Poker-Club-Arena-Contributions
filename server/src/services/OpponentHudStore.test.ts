/** OPPONENT HUD STORE (2026-11-20, lane OPPONENT-HUD): event loading, the 15-second deadline, hardening. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import {
  HUD_CACHE_MAX,
  HUD_CATCHUP_MAX_PAUSE_MS,
  HUD_CATCHUP_PAGE_ROWS,
  HUD_CATCHUP_PAUSE_MS,
  HUD_NLH_PREFLOP_CONSUMERS,
  HUD_NLH_RIVER_CONSUMERS,
  HUD_NLH_TOURNAMENT_CONSUMERS,
  HUD_NLH_TURN_CONSUMERS,
  HUD_READY_DEADLINE_MS,
  HUD_RECONCILE_PAGE_ROWS,
  HUD_RING_MS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  armOpponentHudFromTrial,
  opponentHudSnapshotField,
  setOpponentHudStoreForTest,
  supabaseHudDeps,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  type HudHandRecord,
} from '../engine/opponentHud/OpponentHudProfile.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
function row(id: number, a: number, b: number, at = T0 + id * 1000) {
  return {
    id: H(id),
    created_at: new Date(at).toISOString(),
    game_variant: 'plo5',
    tournament_id: null,
    big_blind: 2,
    button_seat: 1,
    players: [
      { seat: 1, userId: U(a), stack: 400 },
      { seat: 2, userId: U(b), stack: 400 },
    ],
    actions: [
      { seat: 1, userId: U(a), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(b), stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: U(a), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 2, userId: U(b), stage: 'preflop', action: 'fold', amount: 0 },
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: U(a), amount: 8 }],
  };
}
function fakeDeps(
  stored: Map<string, HudStoredRow>,
  opts: { fail?: boolean; hang?: boolean } = {}
) {
  // a sync point at T0 (as after a backfill), unless the test stores its own
  if (!stored.has('plo5|*'))
    stored.set('plo5|*', {
      user_id: '*',
      family: 'plo5',
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    });
  let now = T0;
  const upserts: object[][] = [];
  const deps: OpponentHudStoreDeps & { tick(ms: number): void; upserts: object[][] } = {
    handsPage: undefined,
    async read(ids, family) {
      if (opts.fail) throw new Error('down');
      if (opts.hang) return new Promise(() => {});
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [...stored.values()];
    },
    async upsert(rows) {
      upserts.push(rows);
      const refused: string[] = [];
      for (const r of rows as {
        user_id: string;
        family: string;
        hands: number;
        profile: unknown;
      }[]) {
        const cur = stored.get(`${r.family}|${r.user_id}`);
        // the function's law: a player's row is written only on the revision it was built on
        const special = r.user_id === '*' || r.user_id === '#sync';
        const base = (r as { base_rev?: number }).base_rev;
        if (special ? cur !== undefined && cur.hands > r.hands : base !== (cur?.rev ?? 0))
          refused.push(`${r.family}|${r.user_id}`);
        else
          stored.set(`${r.family}|${r.user_id}`, {
            ...(r as unknown as HudStoredRow),
            rev: (cur?.rev ?? 0) + 1,
          });
      }
      return refused;
    },
    now: () => now,
    tick(ms) {
      now += ms;
    },
    upserts,
  };
  return deps;
}
const flush = () => new Promise((r) => setTimeout(r, 0));
function lifetime(user: number, n: number): HudStoredRow {
  const p = emptyHudProfile(U(user), 'plo5');
  for (let i = 0; i < n; i++)
    applyHudHand(
      p,
      handRecordFromRow(row(10_000 + i, user, 99, T0 - 86_400_000 + i * 1000)) as HudHandRecord
    );
  return { user_id: U(user), family: 'plo5', version: 1, hands: p.hands, wm_ms: p.wm, profile: p };
}

describe('OpponentHudStore: option off is a build without the HUD', () => {
  it('off: zero database statements and zero work on the seat, hand, decision, timer and reconcile paths', async () => {
    let statements = 0;
    const count = <T>(v: T) => {
      statements += 1;
      return v;
    };
    const deps = fakeDeps(new Map([[`plo5|${U(1)}`, lifetime(1, 5)]]));
    const real = { read: deps.read, recent: deps.recent, upsert: deps.upsert };
    deps.read = async (...a) => count(await real.read(...a));
    deps.recent = async (...a) => count(await real.recent(...a));
    deps.upsert = async (...a) => count(await real.upsert(...a));
    deps.handsPage = async () => count([]);
    const alerts: string[] = [];
    deps.alert = (n) => alerts.push(n);
    const store = new OpponentHudStore(deps);
    store.warm([U(1), U(2)], 'plo5', 'sit');
    expect(store.onAcceptedHand(row(1, 1, 2))).toBe(0);
    expect(
      store.packetFor({
        family: 'plo5',
        cash: true,
        heroId: U(9),
        opponentIds: [U(1)],
        street: 'flop',
        atMs: T0,
      })
    ).toEqual({});
    await store.persist();
    await store.prewarm();
    store.tickAlerts();
    deps.tick(36 * 3600_000);
    await store.maybeReconcile();
    await flush();
    expect(statements).toBe(0);
    expect(alerts).toEqual([]);
    expect(store.stats()).toEqual({ ready: 0, loading: 0, failed: 0, dirty: 0, ring: 0 });
  });

  it('switching on catches up from the sync point, then switching off saves once and drops everything', async () => {
    const stored = new Map<string, HudStoredRow>([[`plo5|${U(1)}`, lifetime(1, 5)]]);
    stored.set('plo5|*', {
      user_id: '*',
      family: 'plo5',
      version: 1,
      hands: 0,
      wm_ms: T0 - 60_000,
      profile: { family: {}, stakes: {} },
    });
    const deps = fakeDeps(stored);
    const since = [row(70_001, 1, 2, T0 - 30_000), row(70_002, 1, 3, T0 - 20_000)];
    deps.handsPage = async (afterAt: string) => since.filter((r) => r.created_at > afterAt);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    for (let i = 0; i < 20 && !store.lastActivation; i++) await flush();
    expect(store.lastActivation).toMatchObject({ applied: 4, capped: false });
    expect(store.profile(U(1), 'plo5')!.hands).toBe(7);
    expect(stored.get(`plo5|${U(1)}`)!.hands).toBe(7);
    expect(stored.get('plo5|#sync')).toBeDefined();
    store.setArmed(false);
    await flush();
    await flush();
    expect(store.stats().ready).toBe(0);
  });
});

describe('OpponentHudStore: the switch-on catch-up is rate limited and never ahead of seated players', () => {
  const syncAt = (stored: Map<string, HudStoredRow>, at: number) =>
    stored.set('plo5|*', {
      user_id: '*',
      family: 'plo5',
      version: 1,
      hands: 0,
      wm_ms: at,
      profile: { family: {}, stakes: {} },
    });
  const pager = (rows: ReturnType<typeof row>[], onCall?: (n: number) => void) => {
    const limits: number[] = [];
    let calls = 0;
    const page = async (afterAt: string, afterId: string, limit: number) => {
      limits.push(limit);
      onCall?.(++calls);
      return rows
        .filter((r) => r.created_at > afterAt || (r.created_at === afterAt && r.id > afterId))
        .slice(0, limit);
    };
    return { page, limits, calls: () => calls };
  };

  it('pages of at most HUD_CATCHUP_PAGE_ROWS rows, a pause between pages, doubling on slow pages and halving back', async () => {
    const stored = new Map<string, HudStoredRow>();
    syncAt(stored, T0 - 3 * 3600_000);
    const deps = fakeDeps(stored);
    const rows = Array.from({ length: 600 }, (_, i) =>
      row(80_000 + i, 1 + (i % 20), 21 + (i % 20), T0 - 3 * 3600_000 + i * 1000)
    );
    // pages 2 and 3 of the first pass are slow (1.5 s each): the pause doubles twice, then halves back
    const p = pager(rows, (n) => {
      if (n === 2 || n === 3) deps.tick(1_500);
    });
    deps.handsPage = p.page;
    const pauses: number[] = [];
    deps.sleep = async (ms) => {
      if (ms > 0) pauses.push(ms);
    };
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    for (let i = 0; i < 400 && !store.lastActivation; i++) await flush();
    expect(store.lastActivation).toMatchObject({ applied: 1200, capped: false });
    expect(p.limits.every((l) => l <= HUD_CATCHUP_PAGE_ROWS)).toBe(true);
    expect(p.calls()).toBe(6); // two passes of 250 + 250 + 100
    expect(store.catchupStats.backoffs).toBe(2);
    expect(store.catchupStats.rows).toBe(1200);
    const pagePauses = pauses.filter((ms) => ms >= HUD_CATCHUP_PAUSE_MS);
    expect(pagePauses.slice(0, 2)).toEqual([HUD_CATCHUP_PAUSE_MS, HUD_CATCHUP_PAUSE_MS * 2]); // doubled after slow page 2
    expect(store.catchupStats.maxPauseMs).toBe(HUD_CATCHUP_PAUSE_MS * 4); // and again after slow page 3
    expect(Math.max(...pagePauses)).toBeLessThanOrEqual(HUD_CATCHUP_MAX_PAUSE_MS);
    expect(pagePauses[pagePauses.length - 1]).toBe(HUD_CATCHUP_PAUSE_MS); // recovered
  });

  it('a seated player is loaded before the catch-up reads its next page, and a decision is never blocked', async () => {
    const stored = new Map<string, HudStoredRow>([[`plo5|${U(50)}`, lifetime(50, 12)]]);
    syncAt(stored, T0 - 3600_000);
    const deps = fakeDeps(stored);
    const order: string[] = [];
    const rows = [row(90_001, 1, 2, T0 - 1800_000)];
    deps.handsPage = async (afterAt: string) => {
      order.push('page');
      return rows.filter((r) => r.created_at > afterAt);
    };
    const realRead = deps.read;
    let release: (() => void) | null = null;
    deps.read = async (ids, family, signal) => {
      if (ids.includes(U(50))) {
        await new Promise<void>((r) => (release = r));
        order.push('seat');
      }
      return realRead(ids, family, signal);
    };
    let sleeps = 0;
    deps.sleep = async (ms) => {
      deps.tick(ms);
      if (++sleeps === 5 && release) release();
    };
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    store.warm([U(50)], 'plo5', 'sit'); // the table join, while the switch-on catch-up starts
    // the decision path answers at once while the seat load and the catch-up are both in flight
    const f = store.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [U(50)],
      street: 'preflop',
      atMs: T0,
    });
    expect(f.opponentHud).toBeDefined();
    for (let i = 0; i < 200 && !store.lastActivation; i++) await flush();
    expect(order[0]).toBe('seat');
    expect(order.indexOf('page')).toBeGreaterThan(0);
    expect(store.catchupStats.yieldedToSeats).toBeGreaterThanOrEqual(1);
    expect(store.profile(U(50), 'plo5')!.hands).toBe(12);
    expect(store.readyLatencies.every((ms) => ms < HUD_READY_DEADLINE_MS)).toBe(true);
  });
});

describe('OpponentHudStore', () => {
  it('a sit-down loads the profile ahead of the first decision, and the packet carries it', async () => {
    const stored = new Map([[`plo5|${U(1)}`, lifetime(1, 30)]]);
    const deps = fakeDeps(stored);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    store.warm([U(1), U(2)], 'plo5', 'sit');
    await flush();
    expect(store.ready(U(1), 'plo5')).toBe(true);
    expect(store.ready(U(2), 'plo5')).toBe(true); // no row: the empty profile (population prior)
    const f = store.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [U(1), U(2)],
      street: 'preflop',
      atMs: T0,
    });
    expect(f.opponentHud!.opp[U(1)].hands).toBe(30);
    expect(f.opponentHud!.opp[U(2)].hands).toBe(0);
    expect(store.readyLatencies.every((ms) => ms < HUD_READY_DEADLINE_MS)).toBe(true);
  });

  it('not armed, or not PLO4/PLO5: no field at all (the snapshot is unchanged); a PLO tournament decision gets it', async () => {
    const store = new OpponentHudStore(fakeDeps(new Map()));
    expect(
      store.packetFor({
        family: 'plo5',
        cash: true,
        heroId: U(9),
        opponentIds: [U(1)],
        street: 'flop',
        atMs: T0,
      })
    ).toEqual({});
    store.setArmed(true);
    expect(
      store.packetFor({
        family: 'plo6',
        cash: true,
        heroId: U(9),
        opponentIds: [U(1)],
        street: 'flop',
        atMs: T0,
      })
    ).toEqual({});
    // OPPONENT-HUD-FIX-1 (lead ruling 2026-11-21 18:38Z): tournaments are in scope, behind the same switch row
    expect(
      store.packetFor({
        family: 'plo5',
        cash: false,
        heroId: U(9),
        opponentIds: [U(1)],
        street: 'flop',
        atMs: T0,
        bigBlind: 400,
      }).opponentHud
    ).toBeDefined();
  });

  it('a failing or hanging database never throws and never blocks; the decision proceeds without the profile', async () => {
    for (const o of [{ fail: true }, { hang: true }]) {
      const store = new OpponentHudStore(fakeDeps(new Map(), o));
      store.setArmed(true);
      expect(() => store.warm([U(1)], 'plo5', 'lightning')).not.toThrow();
      await flush();
      const f = store.packetFor({
        family: 'plo5',
        cash: true,
        heroId: U(9),
        opponentIds: [U(1)],
        street: 'preflop',
        atMs: T0,
      });
      expect(f.opponentHud!.opp[U(1)]).toBeUndefined();
    }
  });

  it('every accepted hand updates every dealt player exactly once; a hand during the load is applied after it', async () => {
    const stored = new Map([[`plo5|${U(1)}`, lifetime(1, 10)]]);
    const deps = fakeDeps(stored);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    store.warm([U(1)], 'plo5', 'sit');
    await flush();
    expect(store.onAcceptedHand(row(1, 1, 2))).toBe(1);
    expect(store.onAcceptedHand(row(1, 1, 2))).toBe(0); // the same hand again: nothing
    expect(store.profile(U(1), 'plo5')!.hands).toBe(11);
    // U(2) was warmed by the hand itself and gets the ring hand when it loads
    await flush();
    expect(store.profile(U(2), 'plo5')!.hands).toBe(1);
  });

  it('persist writes dirty profiles; a refused row is merged onto the stored row, never written over lifetime', async () => {
    const stored = new Map<string, HudStoredRow>();
    const deps = fakeDeps(stored);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    store.warm([U(1)], 'plo5', 'sit');
    await flush();
    store.onAcceptedHand(row(2, 1, 3));
    await store.persist();
    expect(stored.get(`plo5|${U(1)}`)!.hands).toBe(1);
    // the backfill lands a lifetime row with more hands (its revision moves); the engine's thin copy must not
    // overwrite it: the save is refused, the engine's two live hands are merged onto the lifetime row and saved
    // (OpponentHudStoreMultiProcess.test.ts holds the multi-writer laws)
    stored.set(`plo5|${U(1)}`, { ...lifetime(1, 50), rev: 7 });
    store.onAcceptedHand(row(3, 1, 3));
    await store.persist();
    expect(stored.get(`plo5|${U(1)}`)!.hands).toBe(52);
    expect(store.ready(U(1), 'plo5')).toBe(true); // never taken away from a seated player
    expect(store.profile(U(1), 'plo5')!.hands).toBe(52);
  });

  it('an opponent still not ready 15 seconds after he was asked for is counted late; before that, missing', async () => {
    enableBrainTelemetry();
    drainFires();
    const deps = fakeDeps(new Map(), { hang: true });
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    store.warm([U(1)], 'plo5', 'sit');
    store.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [U(1)],
      street: 'flop',
      atMs: T0,
    });
    deps.tick(HUD_READY_DEADLINE_MS + 1);
    store.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [U(1)],
      street: 'flop',
      atMs: T0,
    });
    const fires = drainFires().map((f) => f.feature);
    expect(fires).toContain('opponent_hud_packet_opponent_missing');
    expect(fires).toContain('opponent_hud_packet_opponent_late');
  });

  it('a restart loses no hand: boot catches up hand_history since before the last persistence, each hand once', async () => {
    const stored = new Map([[`plo5|${U(1)}`, lifetime(1, 10)]]);
    const deps = fakeDeps(stored);
    deps.tick(86_400_000);
    const late = [
      row(50_001, 1, 2, T0 + 86_400_000 - 60_000),
      row(50_002, 1, 2, T0 + 86_400_000 - 30_000),
    ];
    deps.handsPage = async (afterAt: string) => late.filter((r) => r.created_at > afterAt);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    await store.prewarm();
    expect(store.profile(U(1), 'plo5')!.hands).toBe(12);
    await store.catchUp(new Date(T0).toISOString());
    expect(store.profile(U(1), 'plo5')!.hands).toBe(12);
    // a player warmed after boot gets the caught-up hands from the ring
    store.warm([U(2)], 'plo5', 'sit');
    await flush();
    expect(store.profile(U(2), 'plo5')!.hands).toBe(2);
  });

  it("the packet takes the population prior of the hand's stake", async () => {
    const store = new OpponentHudStore(fakeDeps(new Map()));
    store.setArmed(true);
    store.setPriors('plo5', {
      family: { 'pf.vpip': [0.4, 10] },
      stakes: { b1: { 'pf.vpip': [0.6, 500] } },
    });
    const at1 = store.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [],
      street: 'preflop',
      atMs: T0,
      bigBlind: 1,
    });
    const at5 = store.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [],
      street: 'preflop',
      atMs: T0,
      bigBlind: 5,
    });
    expect(at1.opponentHud!.pri['pf.vpip']).toEqual([0.6, 10]);
    expect(at5.opponentHud!.pri['pf.vpip']).toEqual([0.4, 10]);
  });

  it('failures and late profiles go to Production Alerts once and resolve when clean (never a page)', async () => {
    const alerts: [string, boolean][] = [];
    const deps = fakeDeps(new Map(), { fail: true });
    deps.alert = (name, firing) => alerts.push([name, firing]);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    for (let i = 0; i < 6; i++) {
      store.warm([U(100 + i)], 'plo5', 'sit');
      await flush();
    }
    store.warm([U(1)], 'plo5', 'sit');
    deps.tick(HUD_READY_DEADLINE_MS + 1);
    store.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [U(1)],
      street: 'flop',
      atMs: T0,
    });
    store.tickAlerts();
    store.tickAlerts();
    store.tickAlerts();
    expect(alerts).toEqual([
      ['OpponentHudLoadFailing', true],
      ['OpponentHudProfileLate', true],
      ['OpponentHudLoadFailing', false],
      ['OpponentHudProfileLate', false],
    ]);
  });

  it('nightly verification rebuilds the day from the raw rows and compares; any difference alerts; it never writes a count', async () => {
    const alerts: [string, boolean][] = [];
    const stored = new Map<string, HudStoredRow>();
    const deps = fakeDeps(stored);
    deps.alert = (name, firing) => alerts.push([name, firing]);
    const day0 = Date.parse('2027-01-14T18:00:00Z'); // noon Chicago
    const hands = [
      row(60_001, 1, 2, day0),
      row(60_002, 1, 2, day0 + 60_000),
      row(60_003, 1, 2, day0 + 120_000),
    ];
    let history = hands;
    deps.handsPage = async (
      afterAt: string,
      _id: string,
      _l: number,
      _s: AbortSignal,
      until?: string
    ) => history.filter((r) => r.created_at > afterAt && (!until || r.created_at <= until));
    const store = new OpponentHudStore(deps);
    // armed with no history to catch up, then the profiles track days from the day before
    history = [];
    store.setArmed(true);
    await flush();
    store.warm([U(1), U(2)], 'plo5', 'sit');
    await flush();
    store.onAcceptedHand(row(59_000, 1, 2, day0 - 86_400_000));
    store.onAcceptedHand(hands[0]);
    store.onAcceptedHand(hands[2]);
    history = hands;
    const before = JSON.stringify(store.profile(U(1), 'plo5'));
    const writes = deps.upserts.length;
    // hand 60_002 never reached the engine: reported, NOT applied
    expect(await store.reconcileDay('2027-01-14')).toEqual({
      compared: 2,
      drifted: 2,
      missed: 2,
      extra: 0,
      miscounted: 0,
    });
    expect(JSON.stringify(store.profile(U(1), 'plo5'))).toBe(before);
    expect(store.profile(U(1), 'plo5')!.hands).toBe(3);
    expect(deps.upserts.length).toBe(writes);
    // the root path counts it (the hand arrives late, out of order): the next verification is clean
    store.onAcceptedHand(hands[1]);
    expect(store.profile(U(1), 'plo5')!.hands).toBe(4);
    expect((await store.reconcileDay('2027-01-14')).drifted).toBe(0);
    // a hand counted that hand_history does not hold
    history = hands.slice(0, 2);
    expect(await store.reconcileDay('2027-01-14')).toMatchObject({
      drifted: 2,
      extra: 2,
      missed: 0,
    });
    // the same hands, a different sum (a count that is not what the raw rows give)
    history = hands;
    store.profile(U(1), 'plo5')!.dsum!['2027-01-14'] += 1;
    expect(await store.reconcileDay('2027-01-14')).toMatchObject({ drifted: 1, miscounted: 1 });
    store.profile(U(1), 'plo5')!.dsum!['2027-01-14'] -= 1;
    expect((await store.reconcileDay('2027-01-14')).drifted).toBe(0);
    expect(alerts).toEqual([
      ['OpponentHudDrift', true],
      ['OpponentHudDrift', false],
      ['OpponentHudDrift', true],
      ['OpponentHudDrift', false],
    ]);
    const src = readFileSync(
      fileURLToPath(new URL('./OpponentHudStore.ts', import.meta.url)),
      'utf8'
    );
    const body = src.slice(
      src.indexOf('async reconcileDay('),
      src.indexOf('/** Operator / metrics snapshot. */')
    );
    expect(body).not.toMatch(/applyHudHand|\.dirty|persist\(|upsert\(/);
  });

  it('boot prewarm loads stored profiles and the population priors', async () => {
    const stored = new Map<string, HudStoredRow>([
      [`plo5|${U(1)}`, lifetime(1, 5)],
      [
        'plo5|*',
        {
          user_id: '*',
          family: 'plo5',
          version: 1,
          hands: 0,
          wm_ms: -1,
          profile: { 'pf.vpip': [0.4, 10] },
        },
      ],
    ]);
    const store = new OpponentHudStore(fakeDeps(stored));
    store.setArmed(true);
    expect(await store.prewarm()).toBeGreaterThanOrEqual(1);
    expect(store.ready(U(1), 'plo5')).toBe(true);
  });
});

/**
 * OWNER REQUIREMENTS (3:20 PM Chicago Nov 20; lane OPPONENT-HUD-4, Nov 21): the laws the earlier blocks did not hold.
 */
describe('OpponentHudStore: owner requirements (15 seconds on every seat change; never miscounts; live counters)', () => {
  const ask = (store: OpponentHudStore, opp: number) =>
    store.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [U(opp)],
      street: 'flop',
      atMs: T0,
    });

  it.each(['sit', 'move', 'lightning', 'hand', 'boot'] as const)(
    'a %s starts the load at the seat change: ready ahead of the first decision, with its own load-time counter',
    async (event) => {
      enableBrainTelemetry();
      const stored = new Map([[`plo5|${U(1)}`, lifetime(1, 40)]]);
      const deps = fakeDeps(stored);
      // not among the profiles the switch-on prewarm loads: the seat change is what loads him
      deps.recent = async () => [];
      const store = new OpponentHudStore(deps);
      store.setArmed(true);
      await flush();
      drainFires();
      store.warm([U(1)], 'plo5', event);
      await flush();
      expect(store.ready(U(1), 'plo5')).toBe(true);
      const pk = ask(store, 1).opponentHud!;
      expect(pk.opp[U(1)]).toBeDefined();
      const fires = drainFires().map((f) => f.feature);
      expect(fires).toContain(`opponent_hud_event_${event}`);
      expect(fires).toContain(`opponent_hud_ready_${event}_ms_le100`);
      expect(fires).toContain('opponent_hud_ready_ms_le100');
      // the share of decisions with the profile ready: one ready, none missing or late
      expect(fires).toContain('opponent_hud_packet_opponent_ready');
      expect(fires.some((f) => /packet_opponent_(missing|late)/.test(f))).toBe(false);
      expect(store.readyLatencies.at(-1)).toBeLessThanOrEqual(HUD_READY_DEADLINE_MS);
    }
  );

  it.each(['sit', 'move', 'lightning', 'hand', 'boot'] as const)(
    'a %s whose profile is still not ready after 15 seconds: every such decision is counted late and alerts',
    async (event) => {
      enableBrainTelemetry();
      const alerts: [string, boolean][] = [];
      const deps = fakeDeps(new Map(), { hang: true });
      deps.alert = (name, firing) => alerts.push([name, firing]);
      const store = new OpponentHudStore(deps);
      store.setArmed(true);
      drainFires();
      store.warm([U(1)], 'plo5', event);
      deps.tick(HUD_READY_DEADLINE_MS);
      expect(ask(store, 1).opponentHud!.opp[U(1)]).toBeUndefined();
      expect(drainFires().map((f) => f.feature)).toContain('opponent_hud_packet_opponent_missing');
      deps.tick(1);
      // the decision is answered at once on the population read, never waiting on the store
      const t0 = Date.now();
      expect(ask(store, 1).opponentHud!.opp[U(1)]).toBeUndefined();
      expect(Date.now() - t0).toBeLessThan(50);
      expect(drainFires().map((f) => f.feature)).toContain('opponent_hud_packet_opponent_late');
      store.tickAlerts();
      expect(alerts).toContainEqual(['OpponentHudProfileLate', true]);
    }
  );

  it('a catch-up walking old hands while live hands arrive counts every hand once; none is refused as stale', async () => {
    enableBrainTelemetry();
    const stored = new Map([[`plo5|${U(1)}`, lifetime(1, 10)]]);
    const deps = fakeDeps(stored);
    deps.tick(2 * 86_400_000);
    const old = Array.from({ length: 30 }, (_, i) =>
      row(70_000 + i, 1, 2, T0 + 3_600_000 + i * 60_000)
    );
    deps.handsPage = async (afterAt: string) => old.filter((r) => r.created_at > afterAt);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    store.warm([U(1)], 'plo5', 'sit');
    await flush();
    drainFires();
    // a live hand first (the watermark is now two days ahead of the history still to be walked)
    store.onAcceptedHand(row(80_000, 1, 3, T0 + 2 * 86_400_000));
    await store.catchUp(new Date(T0).toISOString());
    await store.catchUp(new Date(T0).toISOString());
    for (let i = 0; i < 100 && store.catchupStats.pages < 2; i++) await flush();
    expect(store.profile(U(1), 'plo5')!.hands).toBe(10 + 30 + 1);
    expect(drainFires().map((f) => f.feature)).not.toContain('opponent_hud_apply_stale');
  });

  it('a load that succeeds after the ring of recent hands moved on reads the gap back from hand_history, once', async () => {
    const opts = { fail: true };
    const deps = fakeDeps(new Map(), opts);
    const played = [row(90_001, 1, 2, T0 + 1000), row(90_002, 1, 2, T0 + 2000)];
    const elsewhere = row(90_003, 3, 4, T0 + HUD_RING_MS + 60_000);
    deps.handsPage = async (afterAt: string) =>
      [...played, elsewhere].filter((r) => r.created_at > afterAt);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    await flush();
    // the database is down while he sits and plays two hands; the ring then moves past them
    store.warm([U(1)], 'plo5', 'sit');
    await flush();
    for (const h of played) store.onAcceptedHand(h);
    deps.tick(HUD_RING_MS + 60_000);
    store.onAcceptedHand(elsewhere);
    expect(store.stats().ring).toBe(1);
    opts.fail = false;
    store.warm([U(1)], 'plo5', 'hand');
    for (let i = 0; i < 400 && store.profile(U(1), 'plo5')?.hands !== 2; i++)
      await new Promise((r) => setTimeout(r, 5));
    expect(store.profile(U(1), 'plo5')!.hands).toBe(2);
    expect(store.gapCatchUps).toBe(1);
    // read again (a retry): nothing is counted twice
    await store.catchUp(new Date(T0).toISOString());
    expect(store.profile(U(1), 'plo5')!.hands).toBe(2);
  });

  it('the engine wires every seat change to the load and no decision path awaits the store', () => {
    const code = (rel: string) =>
      readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
    // sit-down, table move and Lightning conversion all adopt a seat roster; each hand start; each Lightning hand
    expect(code('engine/ServerTableEngineBase.ts')).toMatch(
      /adoptSeatRoster\(nextRoster: SeatedPlayer\[\]\): string\[\] \{[\s\S]{0,1800}?for \(const p of nextRoster\)[\s\S]{0,400}?warmOpponentHudSeats\(moved, variant, tournamentTable, 'move'\);\s*warmOpponentHudSeats\(seated, variant, tournamentTable, 'sit'\);/
    );
    expect(code('engine/ServerTableEngineHandEvents.ts')).toMatch(
      /warmOpponentHudSeats\(\s*players\.map\(\(p\) => p\.user_id\),[\s\S]{0,120}?'hand'/
    );
    expect(code('lightning/LightningHandHost.ts')).toMatch(
      /warmOpponentHudSeats\(\s*\[\.\.\.this\.participants\.keys\(\)\],[\s\S]{0,80}?'lightning'/
    );
    // boot and cutover: the lane starts the store and every switch delivery arms it (activation catches up)
    const lane = code('engine/horseDecision/lane.ts');
    expect(lane).toMatch(/startOpponentHudStore\(\)/);
    expect(lane).toMatch(/armOpponentHudFromSwitch\(message\)/);
    // every accepted hand reaches the profiles
    expect(code('services/supabase/handHistory.ts')).toMatch(/opponentHudOnAcceptedHand\(/);
    // the decision takes what is warm: the snapshot field is spread synchronously, never awaited
    for (const f of ['engine/ServerTableEngineTurns.ts', 'lightning/LightningHorse.ts']) {
      const src = code(f);
      expect(src).toMatch(/\.\.\.opponentHudSnapshotField\(/);
      expect(src).not.toMatch(/await\s+opponentHudSnapshotField|await\s+warmOpponentHudSeats/);
    }
    const store = code('services/OpponentHudStore.ts');
    const packetFor = store.slice(
      store.indexOf('  packetFor(input: {'),
      store.indexOf('  onAcceptedHand(row: unknown)')
    );
    expect(packetFor).not.toMatch(/\bawait\b|\basync\b/);
    const field = store.slice(
      store.indexOf('export function opponentHudSnapshotField('),
      store.indexOf('export function armOpponentHudFromSwitch(')
    );
    expect(field).not.toMatch(/\bawait\b|\basync\b/);
  });

  it('AUDIT-24H P1-2: opponentHudSnapshotField attaches packets ONLY for PLO4/PLO5 cash (never NLH or tournaments)', () => {
    const store = new OpponentHudStore(fakeDeps(new Map()));
    store.setArmed(true);
    setOpponentHudStoreForTest(store);
    try {
      const players = [{ user_id: U(1) }, { user_id: U(2) }];
      // PLO4 and PLO5 cash get packets
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'plo4', gameMode: 'cash', stage: 'flop', players, bigBlind: 2 },
          U(1),
          T0
        ).opponentHud?.family
      ).toBe('plo4');
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'plo5', gameMode: 'cash', stage: 'turn', players, bigBlind: 2 },
          U(1),
          T0
        ).opponentHud?.family
      ).toBe('plo5');
      // NLH cash, NLH tournament, PLO4/PLO5 tournaments, and PLO6 get {} (zero IPC bloat)
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'nlh', gameMode: 'cash', stage: 'flop', players, bigBlind: 2 },
          U(1),
          T0
        )
      ).toEqual({});
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'nlh', gameMode: 'tournament', stage: 'flop', players, bigBlind: 200 },
          U(1),
          T0
        )
      ).toEqual({});
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'plo5', gameMode: 'tournament', stage: 'flop', players, bigBlind: 200 },
          U(1),
          T0
        )
      ).toEqual({});
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'plo4', tournament: { id: 't1' }, stage: 'flop', players, bigBlind: 200 },
          U(1),
          T0
        )
      ).toEqual({});
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'plo6', gameMode: 'cash', stage: 'flop', players, bigBlind: 2 },
          U(1),
          T0
        )
      ).toEqual({});
    } finally {
      setOpponentHudStoreForTest(null);
    }
  });

  it('an NLH river consumer opts in the heads-up NLH cash river decision only, and only while it is switched', () => {
    const store = new OpponentHudStore(fakeDeps(new Map()));
    store.setArmed(true);
    setOpponentHudStoreForTest(store);
    try {
      const two = [{ user_id: U(1) }, { user_id: U(2) }];
      const three = [...two, { user_id: U(3) }];
      const folded = [...two, { user_id: U(3), is_folded: true }];
      const sittingOut = [...two, { user_id: U(3), is_sitting_out: true }];
      const allInThird = [...two, { user_id: U(3), is_sitting_out: true, is_all_in: true }];
      const river = (players: typeof three, extra: Record<string, unknown> = {}) =>
        opponentHudSnapshotField(
          { gameVariant: 'nlh', gameMode: 'cash', stage: 'river', players, bigBlind: 2, ...extra },
          U(1),
          T0
        );
      // no consumer switched: nothing, as before
      expect(river(two)).toEqual({});
      // the switch reading names the consumer: on, shadow and on_shadow opt in; off and absent do not
      for (const [state, attached] of [
        ['on', true],
        ['shadow', true],
        ['on_shadow', true],
        ['off', false],
      ] as const) {
        store.setNlhRiverConsumer(false);
        armOpponentHudFromSwitch({
          status: 'ok',
          config: {
            version: 2,
            style: { version: 1, options: {} },
            options: { omahaOpponentLifetimeHud: 'on', [HUD_NLH_RIVER_CONSUMERS[0]]: state },
          },
        });
        expect(store.nlhRiverConsumer(), state).toBe(attached);
      }
      store.setNlhRiverConsumer(true);
      expect(river(two).opponentHud?.family).toBe('nlh');
      expect(river(folded).opponentHud?.family).toBe('nlh');
      // a seat sitting out holds no cards; a third player all in is still in the hand
      expect(river(sittingOut).opponentHud?.family).toBe('nlh');
      expect(river(allInThird)).toEqual({});
      // not multiway, not another street, not a tournament
      expect(river(three)).toEqual({});
      for (const stage of ['preflop', 'flop', 'turn'])
        expect(
          opponentHudSnapshotField(
            { gameVariant: 'nlh', gameMode: 'cash', stage, players: two, bigBlind: 2 },
            U(1),
            T0
          )
        ).toEqual({});
      expect(river(two, { gameMode: 'tournament' })).toEqual({});
      expect(river(two, { tournament: { id: 't1' } })).toEqual({});
      // disarmed, the consumer attaches nothing
      store.setArmed(false);
      expect(river(two)).toEqual({});
    } finally {
      setOpponentHudStoreForTest(null);
    }
  });

  it('an NLH turn consumer opts in the heads-up NLH cash turn decision only, and only while it is switched', () => {
    const store = new OpponentHudStore(fakeDeps(new Map()));
    store.setArmed(true);
    setOpponentHudStoreForTest(store);
    try {
      const two = [{ user_id: U(1) }, { user_id: U(2) }];
      const three = [...two, { user_id: U(3) }];
      const at = (
        stage: string,
        players: { user_id: string; is_folded?: boolean }[],
        extra: Record<string, unknown> = {}
      ) =>
        opponentHudSnapshotField(
          { gameVariant: 'nlh', gameMode: 'cash', stage, players, bigBlind: 2, ...extra },
          U(1),
          T0
        );
      // no consumer switched: nothing, as before
      expect(at('turn', two)).toEqual({});
      // the river consumer alone never attaches the turn, and the turn consumer alone never attaches the river
      store.setNlhRiverConsumer(true);
      expect(at('turn', two)).toEqual({});
      expect(at('river', two).opponentHud?.family).toBe('nlh');
      store.setNlhRiverConsumer(false);
      for (const [state, attached] of [
        ['on', true],
        ['shadow', true],
        ['on_shadow', true],
        ['off', false],
      ] as const) {
        store.setNlhTurnConsumer(false);
        armOpponentHudFromSwitch({
          status: 'ok',
          config: {
            version: 2,
            style: { version: 1, options: {} },
            options: { omahaOpponentLifetimeHud: 'on', [HUD_NLH_TURN_CONSUMERS[0]]: state },
          },
        });
        expect(store.nlhTurnConsumer(), state).toBe(attached);
        expect(store.nlhRiverConsumer(), state).toBe(false);
      }
      store.setNlhTurnConsumer(true);
      expect(at('turn', two).opponentHud?.family).toBe('nlh');
      expect(at('turn', [...two, { user_id: U(3), is_folded: true }]).opponentHud?.family).toBe(
        'nlh'
      );
      // not multiway, not another street, not a tournament
      expect(at('turn', three)).toEqual({});
      for (const stage of ['preflop', 'flop', 'river']) expect(at(stage, two)).toEqual({});
      expect(at('turn', two, { gameMode: 'tournament' })).toEqual({});
      expect(at('turn', two, { tournament: { id: 't1' } })).toEqual({});
      // disarmed, the consumer attaches nothing
      store.setArmed(false);
      expect(at('turn', two)).toEqual({});
    } finally {
      setOpponentHudStoreForTest(null);
    }
  });

  it('AUDIT-24H P1-2: boot prewarm queries only PLO4/PLO5 and NLH cache traffic can never evict PLO4/PLO5 profiles', async () => {
    const p1 = emptyHudProfile(U(1), 'plo4');
    const p3 = emptyHudProfile(U(3), 'nlh');
    const stored = new Map<string, HudStoredRow>([
      [
        `plo4|${U(1)}`,
        { user_id: U(1), family: 'plo4', version: 1, hands: 0, wm_ms: -1, rev: 1, profile: p1 },
      ],
      [`plo5|${U(2)}`, lifetime(2, 5)],
      [
        `nlh|${U(3)}`,
        { user_id: U(3), family: 'nlh', version: 1, hands: 0, wm_ms: -1, rev: 1, profile: p3 },
      ],
    ]);
    const prewarmFamilies: string[] = [];
    const deps = fakeDeps(stored);
    const baseRecent = deps.recent;
    deps.recent = async (family, sinceIso, afterUser, limit, signal) => {
      prewarmFamilies.push(family);
      return baseRecent(family, sinceIso, afterUser, limit, signal);
    };
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    await store.prewarm();
    // prewarm never queries NLH (only PLO4 & PLO5)
    expect(new Set(prewarmFamilies)).toEqual(new Set(['plo4', 'plo5']));
    expect(prewarmFamilies).not.toContain('nlh');
    expect(store.ready(U(1), 'plo4')).toBe(true);
    expect(store.ready(U(2), 'plo5')).toBe(true);
    expect(store.ready(U(3), 'nlh')).toBe(false);

    // Flood NLH past HUD_CACHE_MAX clean entries: NLH evicts only NLH, never PLO4 or PLO5
    const nlhBatch = Array.from({ length: HUD_CACHE_MAX + 5 }, (_, i) => U(10_000 + i));
    const batchSize = 250;
    for (let i = 0; i < nlhBatch.length; i += batchSize) {
      store.warm(nlhBatch.slice(i, i + batchSize), 'nlh', 'sit');
    }
    await flush();
    await flush();
    expect(store.ready(U(1), 'plo4')).toBe(true);
    expect(store.ready(U(2), 'plo5')).toBe(true);
  });

  it('AUDIT-24H P1-2: catchUp and reconcileDay cap page limits <= 500 and recover via adaptive retry on transient statement timeouts', async () => {
    const dayStart = Date.parse('2027-01-14T12:00:00Z');
    const hands = [
      row(70_001, 1, 2, dayStart + 1000),
      row(70_002, 1, 2, dayStart + 2000),
      row(70_003, 1, 2, dayStart + 3000),
    ];
    const deps = fakeDeps(new Map());
    deps.sleep = async () => {};
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    store.warm([U(1), U(2)], 'plo5', 'sit');
    await flush();

    const catchUpLimits: number[] = [];
    let catchUpTimedOut = false;
    deps.handsPage = async (afterAt, afterId, limit) => {
      catchUpLimits.push(limit);
      if (!catchUpTimedOut) {
        catchUpTimedOut = true;
        throw new Error('canceling statement due to statement timeout');
      }
      return hands
        .filter((r) => r.created_at > afterAt || (r.created_at === afterAt && r.id > afterId))
        .slice(0, limit);
    };
    const applied = await store.catchUp(new Date(dayStart).toISOString());
    expect(applied).toBe(6);
    expect(Math.max(...catchUpLimits)).toBeLessThanOrEqual(HUD_CATCHUP_PAGE_ROWS);
    expect(catchUpLimits[0]).toBe(HUD_CATCHUP_PAGE_ROWS);
    expect(catchUpLimits[1]).toBe(Math.floor(HUD_CATCHUP_PAGE_ROWS / 2));

    // Now test reconcileDay with a transient timeout on attempt 1
    const reconcileLimits: number[] = [];
    let reconcileTimedOut = false;
    deps.handsPage = async (afterAt, afterId, limit) => {
      reconcileLimits.push(limit);
      if (!reconcileTimedOut) {
        reconcileTimedOut = true;
        throw new Error('canceling statement due to statement timeout');
      }
      return hands
        .filter((r) => r.created_at > afterAt || (r.created_at === afterAt && r.id > afterId))
        .slice(0, limit);
    };
    const rec = await store.reconcileDay('2027-01-14');
    expect(rec.drifted).toBe(0);
    expect(Math.max(...reconcileLimits)).toBeLessThanOrEqual(HUD_RECONCILE_PAGE_ROWS);
    expect(reconcileLimits[0]).toBe(HUD_RECONCILE_PAGE_ROWS);
    expect(reconcileLimits[1]).toBe(Math.floor(HUD_RECONCILE_PAGE_ROWS / 2));
  });
});

describe('OpponentHudStore: the production hands-page dependency lets the adaptive retry see a database timeout', () => {
  const dayStart = Date.parse('2027-01-14T12:00:00Z');
  const hands = [
    row(71_001, 1, 2, dayStart + 1000),
    row(71_002, 1, 2, dayStart + 2000),
    row(71_003, 1, 2, dayStart + 3000),
  ];
  type DbError = { code: string; message: string; details?: string; hint?: string };
  type DbAnswer = { data: unknown; error: DbError | null; status: number };
  /** A database client as the production dependencies call it: `.rpc(name, args).abortSignal(signal)`. */
  function stubClient(handsPage: (args: Record<string, unknown>, call: number) => DbAnswer) {
    const pageCalls: Record<string, unknown>[] = [];
    // closed while the store is armed and warmed (its switch-on catch-up reads pages too): only the read under test counts
    const gate = { open: false };
    const client = {
      rpc(name: string, args: Record<string, unknown>) {
        return {
          async abortSignal(): Promise<DbAnswer> {
            if (name !== 'fn_opponent_hud_hands_page_v2' || !gate.open)
              return { data: [], error: null, status: 200 };
            pageCalls.push(args);
            return handsPage(args, pageCalls.length);
          },
        };
      },
    };
    return { client, pageCalls, gate };
  }
  const page = (args: Record<string, unknown>): DbAnswer => ({
    data: hands
      .filter(
        (r) =>
          r.created_at > String(args.p_after_at) ||
          (r.created_at === args.p_after_at && r.id > String(args.p_after_id))
      )
      .slice(0, Number(args.p_limit)),
    error: null,
    status: 200,
  });
  async function storeOver(client: unknown) {
    const store = new OpponentHudStore({
      ...supabaseHudDeps(client),
      sleep: async () => {},
      now: () => dayStart,
    });
    store.setArmed(true);
    store.warm([U(1), U(2)], 'plo5', 'sit');
    await flush();
    await flush();
    await flush();
    return store;
  }

  it('a statement timeout from the database is retried on a smaller page and the read then succeeds', async () => {
    const { client, pageCalls, gate } = stubClient((args, call) =>
      call === 1
        ? {
            data: null,
            error: { code: '57014', message: 'canceling statement due to statement timeout' },
            status: 500,
          }
        : page(args)
    );
    const store = await storeOver(client);
    gate.open = true;
    const applied = await store.catchUp(new Date(dayStart).toISOString());
    expect(applied).toBe(6);
    expect(pageCalls.length).toBeGreaterThanOrEqual(2);
    expect(pageCalls[0].p_limit).toBe(HUD_CATCHUP_PAGE_ROWS);
    expect(pageCalls[1].p_limit).toBe(Math.floor(HUD_CATCHUP_PAGE_ROWS / 2));
  });

  it('a database error that is not transient still fails on the first attempt', async () => {
    const { client, pageCalls, gate } = stubClient(() => ({
      data: null,
      error: {
        code: '42501',
        message: 'permission denied for function fn_opponent_hud_hands_page',
      },
      status: 403,
    }));
    const store = await storeOver(client);
    gate.open = true;
    expect(await store.catchUp(new Date(dayStart).toISOString())).toBe(0);
    expect(pageCalls.length).toBe(1);
    // the nightly comparison reads through the same wrapper: one more call, again no retry, nothing compared
    expect((await store.reconcileDay('2027-01-14')).compared).toBe(0);
    expect(pageCalls.length).toBe(2);
    const ac = new AbortController();
    await expect(
      supabaseHudDeps(client).handsPage!(new Date(dayStart).toISOString(), H(0), 500, ac.signal)
    ).rejects.toThrow(
      /^opponent hud hands page failed \(code 42501, http 403\): permission denied/
    );
  });

  it('the error carries the code, the status and one bounded line of the message: no details, hint or address', async () => {
    const { client, gate } = stubClient(() => ({
      data: null,
      error: {
        code: '08006',
        message: `connection to postgresql://svc:hunter2@db.internal:5432/postgres lost\n${'x'.repeat(900)}`,
        details: 'Failing row contains (secret-row-value)',
        hint: 'secret-hint',
      },
      status: 503,
    }));
    gate.open = true;
    const ac = new AbortController();
    const err = await supabaseHudDeps(client).handsPage!(
      new Date(dayStart).toISOString(),
      H(0),
      500,
      ac.signal
    ).then(
      () => null,
      (e: Error) => e
    );
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message.startsWith('opponent hud hands page failed (code 08006, http 503): ')).toBe(
      true
    );
    expect(message).not.toMatch(/hunter2|db\.internal|secret-row-value|secret-hint|\n/);
    expect(message.length).toBeLessThanOrEqual(300);
  });
});

describe('OpponentHudStore: the switch-on catch-up reads its pages through the bounded adaptive retry (production dependencies)', () => {
  const dayStart = Date.parse('2027-01-14T12:00:00Z');
  const hands = [
    row(72_001, 1, 2, dayStart + 1000),
    row(72_002, 1, 2, dayStart + 2000),
    row(72_003, 1, 2, dayStart + 3000),
  ];
  type DbAnswer = {
    data: unknown;
    error: { code: string; message: string } | null;
    status: number;
  };
  const timeout: DbAnswer = {
    data: null,
    error: { code: '57014', message: 'canceling statement due to statement timeout' },
    status: 500,
  };
  const page = (args: Record<string, unknown>): DbAnswer => ({
    data: hands
      .filter(
        (r) =>
          r.created_at > String(args.p_after_at) ||
          (r.created_at === args.p_after_at && r.id > String(args.p_after_id))
      )
      .slice(0, Number(args.p_limit)),
    error: null,
    status: 200,
  });
  /** A database client as the production dependencies call it; every statement that is not a hands page is empty. */
  function stubClient(handsPage: (args: Record<string, unknown>, call: number) => DbAnswer) {
    const pageCalls: Record<string, unknown>[] = [];
    const client = {
      rpc(name: string, args: Record<string, unknown>) {
        return {
          async abortSignal(): Promise<DbAnswer> {
            if (name !== 'fn_opponent_hud_hands_page_v2')
              return { data: [], error: null, status: 200 };
            pageCalls.push(args);
            return handsPage(args, pageCalls.length);
          },
        };
      },
    };
    return { client, pageCalls };
  }
  /** Switch the option on over the production dependencies and wait for the switch-on catch-up (catchUpInto). */
  async function switchOn(client: unknown) {
    enableBrainTelemetry();
    drainFires();
    const store = new OpponentHudStore({
      ...supabaseHudDeps(client),
      sleep: async () => {},
      now: () => dayStart + 60_000,
    });
    store.setArmed(true);
    for (let i = 0; i < 400 && !store.lastActivation; i++) await flush();
    const fires = drainFires().map((f) => f.feature);
    return { store, fires };
  }

  it('one statement timeout is retried on half the rows and the catch-up then applies every hand', async () => {
    const { client, pageCalls } = stubClient((args, call) => (call === 1 ? timeout : page(args)));
    const { store, fires } = await switchOn(client);
    expect(store.lastActivation).toMatchObject({ applied: 6 });
    expect(pageCalls[0].p_limit).toBe(HUD_CATCHUP_PAGE_ROWS);
    expect(pageCalls[1].p_limit).toBe(Math.floor(HUD_CATCHUP_PAGE_ROWS / 2));
    expect(pageCalls.length).toBe(3); // pass 1: the timeout, its retry; pass 2: one page
    expect(store.catchupStats.retries).toBe(1);
    expect(fires).toContain('opponent_hud_hands_page_retry');
    expect(fires).not.toContain('opponent_hud_catchup_failed');
    expect(fires).not.toContain('opponent_hud_catchup_incomplete');
    store.setArmed(false);
    await flush();
  });

  it('a page that keeps timing out is read at most 5 times (4 retries, halving to the floor), then the catch-up is incomplete', async () => {
    const { client, pageCalls } = stubClient(() => timeout);
    const { store, fires } = await switchOn(client);
    expect(pageCalls.map((c) => c.p_limit)).toEqual([250, 125, 62, 31, 25]);
    expect(store.lastActivation).toMatchObject({ applied: 0 });
    expect(store.catchupStats.retries).toBe(4);
    expect(fires).toContain('opponent_hud_catchup_failed');
    expect(fires).toContain('opponent_hud_catchup_incomplete');
    store.setArmed(false);
    await flush();
  });

  it('a database error that is not transient fails on the first attempt', async () => {
    const { client, pageCalls } = stubClient(() => ({
      data: null,
      error: {
        code: '42501',
        message: 'permission denied for function fn_opponent_hud_hands_page',
      },
      status: 403,
    }));
    const { store, fires } = await switchOn(client);
    expect(pageCalls.length).toBe(1);
    expect(store.lastActivation).toMatchObject({ applied: 0 });
    expect(store.catchupStats.retries).toBe(0);
    expect(fires).not.toContain('opponent_hud_hands_page_retry');
    expect(fires).toContain('opponent_hud_catchup_failed');
    expect(fires).toContain('opponent_hud_catchup_incomplete');
    store.setArmed(false);
    await flush();
  });

  it('no retry is started once the option is off', async () => {
    const holder: { store: OpponentHudStore | null } = { store: null };
    const { client, pageCalls } = stubClient(() => {
      holder.store?.setArmed(false); // switched off while the first page is being read
      return timeout;
    });
    const store = new OpponentHudStore({
      ...supabaseHudDeps(client),
      sleep: async () => {},
      now: () => dayStart + 60_000,
    });
    holder.store = store;
    store.setArmed(true);
    for (let i = 0; i < 400 && !store.lastActivation; i++) await flush();
    await flush();
    expect(pageCalls.length).toBe(1);
    expect(store.armed()).toBe(false);
  });
});

describe('OpponentHudStore: a nightly verification that could not complete is reported, never read as a clean night', () => {
  const day0 = Date.parse('2027-01-14T18:00:00Z'); // noon Chicago
  const hands = [row(73_001, 1, 2, day0), row(73_002, 1, 2, day0 + 60_000)];
  async function armed() {
    const alerts: [string, boolean, string][] = [];
    const deps = fakeDeps(new Map());
    deps.sleep = async () => {};
    deps.alert = (name, firing, summary) => alerts.push([name, firing, summary]);
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    await flush();
    store.warm([U(1), U(2)], 'plo5', 'sit');
    await flush();
    store.onAcceptedHand(row(72_900, 1, 2, day0 - 86_400_000));
    for (const h of hands) store.onAcceptedHand(h);
    enableBrainTelemetry();
    drainFires();
    return { store, deps, alerts };
  }
  const reader =
    (rows: ReturnType<typeof row>[]) =>
    async (afterAt: string, afterId: string, limit: number, _s: AbortSignal, until?: string) =>
      rows
        .filter(
          (r) =>
            (r.created_at > afterAt || (r.created_at === afterAt && r.id > afterId)) &&
            (!until || r.created_at <= until)
        )
        .slice(0, limit);

  it('a hands page that cannot be read: the result says failed, the store keeps the stage and reason, a counter and the alert fire, nothing throws', async () => {
    const { store, deps, alerts } = await armed();
    let calls = 0;
    deps.handsPage = async () => {
      calls += 1;
      throw new Error(
        'opponent hud hands page failed (code 42501, http 403): permission denied for function fn_opponent_hud_hands_page'
      );
    };
    const before = JSON.stringify(store.profile(U(1), 'plo5'));
    const writes = deps.upserts.length;
    const res = await store.reconcileDay('2027-01-14');
    expect(res).toEqual({
      compared: 0,
      drifted: 0,
      missed: 0,
      extra: 0,
      miscounted: 0,
      failed: 'hands_page',
    });
    expect(calls).toBe(1);
    expect(store.lastReconcileFailure).toMatchObject({ day: '2027-01-14', stage: 'hands_page' });
    expect(store.lastReconcileFailure!.reason).toMatch(/code 42501, http 403.*permission denied/);
    expect(store.lastReconcile).toBeNull();
    expect(store.reconcileFailures).toBe(1);
    const fires = drainFires().map((f) => f.feature);
    expect(fires).toContain('opponent_hud_reconcile_failed');
    expect(fires).toContain('opponent_hud_reconcile_failed_hands_page');
    expect(fires).not.toContain('opponent_hud_reconcile_clean');
    expect(alerts.length).toBe(1);
    expect(alerts[0][0]).toBe('OpponentHudDrift');
    expect(alerts[0][1]).toBe(true);
    expect(alerts[0][2]).toMatch(/could not complete \(hands_page: .*NOT verified/);
    // verification only: no profile changed, nothing was written
    expect(JSON.stringify(store.profile(U(1), 'plo5'))).toBe(before);
    expect(deps.upserts.length).toBe(writes);

    // the next night that completes clears the failure and resolves the alert
    deps.handsPage = reader(hands);
    const ok = await store.reconcileDay('2027-01-14');
    expect(ok).toEqual({ compared: 2, drifted: 0, missed: 0, extra: 0, miscounted: 0 });
    expect('failed' in ok).toBe(false);
    expect(store.lastReconcileFailure).toBeNull();
    expect(store.lastReconcile).toMatchObject({ day: '2027-01-14', compared: 2, drifted: 0 });
    expect(store.reconcileFailures).toBe(1);
    expect(alerts.map((a) => [a[0], a[1]])).toEqual([
      ['OpponentHudDrift', true],
      ['OpponentHudDrift', false],
    ]);
  });

  it('a page that keeps timing out is given up after the bounded retries and reported the same way, with one bounded line of reason', async () => {
    const { store, deps } = await armed();
    const limits: number[] = [];
    deps.handsPage = async (_a, _i, limit) => {
      limits.push(limit);
      throw new Error(
        `canceling statement due to statement timeout at postgresql://svc:hunter2@db.internal:5432/postgres\n${'x'.repeat(900)}`
      );
    };
    const res = await store.reconcileDay('2027-01-14');
    expect(res.failed).toBe('hands_page');
    expect(res.compared).toBe(0);
    expect(limits).toEqual([500, 250, 125, 62, 31]);
    const reason = store.lastReconcileFailure!.reason;
    expect(reason).toMatch(/statement timeout/);
    expect(reason).not.toMatch(/hunter2|db\.internal|\n/);
    expect(reason.length).toBeLessThanOrEqual(200);
  });
});

describe('OpponentHudStore: the nightly verification waits for the catch-up of the day it verifies', () => {
  // 2026-11-24 production (alert 448614): the switch went on at 05:08 Chicago with a sync point 28 hours old; the first
  // alert tick (05:13) ran the 04:40 verification of the previous day while the switch-on catch-up was still reading,
  // so it compared profiles that had not yet absorbed the day's hands (1,867 of 1,892 "differ", 620,057 "not counted")
  // and raised OpponentHudDrift; when the catch-up finished every hand was in its profile (646,086 of 646,086).
  it('a verification that falls due during the catch-up is deferred (no alert, the day not consumed) and runs clean after it', async () => {
    const alerts: [string, boolean][] = [];
    const day0 = Date.parse('2027-01-14T18:00:00Z'); // noon Chicago, 2027-01-14
    const user = (n: number): HudStoredRow => {
      // a profile that has tracked its day lists since the day before (so the verification can compare it)
      const p = emptyHudProfile(U(n), 'plo5');
      applyHudHand(p, handRecordFromRow(row(59_000 + n, 1, 2, day0 - 86_400_000)) as HudHandRecord);
      return { user_id: U(n), family: 'plo5', version: 1, hands: p.hands, wm_ms: p.wm, profile: p };
    };
    const stored = new Map<string, HudStoredRow>([
      [`plo5|${U(1)}`, user(1)],
      [`plo5|${U(2)}`, user(2)],
      // the sync point (the backfill's last hand) is an hour before the day's hands: the catch-up must count them
      [
        'plo5|*',
        {
          user_id: '*',
          family: 'plo5',
          version: 1,
          hands: 0,
          wm_ms: day0 - 3600_000,
          profile: { family: {}, stakes: {} },
        },
      ],
    ]);
    const deps = fakeDeps(stored);
    deps.alert = (name, firing) => alerts.push([name, firing]);
    deps.sleep = async () => {};
    const hands = [
      row(60_001, 1, 2, day0),
      row(60_002, 1, 2, day0 + 60_000),
      row(60_003, 1, 2, day0 + 120_000),
    ];
    // the switch-on catch-up reads 250-row pages, the verification 500-row pages: hold the catch-up until released
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    deps.handsPage = async (
      afterAt: string,
      _id: string,
      limit: number,
      _s: AbortSignal,
      until?: string
    ) => {
      if (limit === HUD_CATCHUP_PAGE_ROWS) await gate;
      return hands.filter((r) => r.created_at > afterAt && (!until || r.created_at <= until));
    };
    // 05:00 Chicago on 2027-01-15: past the 04:40 verification time
    deps.tick(Date.parse('2027-01-15T11:00:00Z') - deps.now());
    const store = new OpponentHudStore(deps);
    enableBrainTelemetry();
    drainFires();
    store.setArmed(true);
    for (let i = 0; i < 10; i++) await flush();
    // the verification falls due while the catch-up is still reading: not run, not alerted, the day not consumed
    await store.maybeReconcile();
    expect(alerts).toEqual([]);
    expect(store.lastReconcile).toBeNull();
    expect(drainFires().map((f) => f.feature)).toContain('opponent_hud_reconcile_deferred');
    // called directly mid catch-up, it reports "not verified" and leaves the alert alone
    expect(await store.reconcileDay('2027-01-14')).toMatchObject({
      compared: 0,
      drifted: 0,
      deferred: 'catchup_in_progress',
    });
    expect(alerts).toEqual([]);
    // the catch-up completes; the next alert tick verifies the day: every hand counted, nothing raised
    release();
    for (let i = 0; i < 50; i++) await flush();
    expect(store.profile(U(1), 'plo5')!.hands).toBe(4);
    await store.maybeReconcile();
    expect(store.lastReconcile).toEqual({
      day: '2027-01-14',
      compared: 2,
      drifted: 0,
      missed: 0,
      extra: 0,
      miscounted: 0,
    });
    expect(alerts).toEqual([]);
    store.stop();
  });

  it('indexes ring hands per player for O(player hands) load/reloadMerge replay and evicts ringByPlayer buckets cleanly (5dce66d5)', async () => {
    const t0 = Date.parse('2027-01-14T12:00:00Z');
    const deps = fakeDeps(new Map());
    deps.tick(t0 - deps.now());
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    await flush();

    // Populate the ring with 200 hands for unrelated players (10..29) plus 3 hands for U(1)/U(2).
    for (let i = 0; i < 200; i++) {
      const a = 10 + (i % 10);
      const b = 20 + (i % 10);
      store.onAcceptedHand(row(80_000 + i, a, b, t0 + i * 1_000));
    }
    store.onAcceptedHand(row(81_001, 1, 2, t0 + 201_000));
    store.onAcceptedHand(row(81_002, 1, 2, t0 + 202_000));
    store.onAcceptedHand(row(81_003, 1, 2, t0 + 203_000));
    expect(store.stats().ring).toBe(203);

    // Loading U(1) replays only U(1)'s 3 indexed ring hands in order.
    store.warm([U(1)], 'plo5', 'sit');
    await flush();
    await flush();
    expect(store.profile(U(1), 'plo5')?.hands).toBe(3);

    // Advance past HUD_RING_MS so all 203 hands age out; ring and per-player index stay bounded.
    deps.tick(HUD_RING_MS + 500_000);
    store.onAcceptedHand(row(82_001, 3, 4, deps.now()));
    expect(store.stats().ring).toBe(1);
    const indexSize = (store as unknown as { ringByPlayer: Map<string, unknown[]> }).ringByPlayer
      .size;
    expect(indexSize).toBe(2);

    // Deactivation clears both ring and per-player index.
    store.setArmed(false);
    await flush();
    await flush();
    expect(store.stats().ring).toBe(0);
    expect((store as unknown as { ringByPlayer: Map<string, unknown[]> }).ringByPlayer.size).toBe(
      0
    );
    store.stop();
  });

  it('N-C1 / X-C4: arms independently for NLH cash preflop/multiway, NLH tournaments, and split trials without leaking into PLO4/PLO5 when omahaOpponentLifetimeHud is off', async () => {
    expect(HUD_NLH_PREFLOP_CONSUMERS).toContain('holdemCashAdaptationParityIsPriced');
    expect(HUD_NLH_TOURNAMENT_CONSUMERS).toContain('holdemTournamentPostflopParityIsPriced');
    expect(HUD_NLH_TOURNAMENT_CONSUMERS).toContain('holdemTournamentShortStackAndBountyIsPriced');

    const stored = new Map<string, HudStoredRow>([
      [
        `nlh|${U(3)}`,
        {
          user_id: U(3),
          family: 'nlh',
          version: 1,
          hands: 0,
          wm_ms: -1,
          rev: 1,
          profile: emptyHudProfile(U(3), 'nlh'),
        },
      ],
    ]);
    const prewarmFamilies: string[] = [];
    const deps = fakeDeps(stored);
    const baseRecent = deps.recent;
    deps.recent = async (family, sinceIso, afterUser, limit, signal) => {
      prewarmFamilies.push(family);
      return baseRecent(family, sinceIso, afterUser, limit, signal);
    };
    const store = new OpponentHudStore(deps);
    setOpponentHudStoreForTest(store);
    try {
      const three = [{ user_id: U(1) }, { user_id: U(2) }, { user_id: U(3) }];

      // 1. All OFF: disarmed, byte-identical {} everywhere.
      armOpponentHudFromSwitch({
        status: 'ok',
        config: {
          version: 2,
          style: { version: 1, options: {} },
          options: { omahaOpponentLifetimeHud: 'off' },
        },
      });
      expect(store.armed()).toBe(false);
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'nlh', gameMode: 'cash', stage: 'preflop', players: three, bigBlind: 2 },
          U(1),
          T0
        )
      ).toEqual({});
      expect(
        opponentHudSnapshotField(
          {
            gameVariant: 'nlh',
            gameMode: 'tournament',
            stage: 'flop',
            players: three,
            bigBlind: 200,
          },
          U(1),
          T0
        )
      ).toEqual({});

      // 2. NLH cash adaptation parity ON while omahaOpponentLifetimeHud is OFF:
      // arms store, prewarms 'nlh', attaches NLH cash preflop + multiway postflop, NEVER attaches PLO4/PLO5 cash or NLH tournament!
      armOpponentHudFromSwitch({
        status: 'ok',
        config: {
          version: 2,
          style: { version: 1, options: {} },
          options: {
            omahaOpponentLifetimeHud: 'off',
            holdemCashAdaptationParityIsPriced: 'shadow',
          },
        },
      });
      await flush();
      expect(store.armed()).toBe(true);
      expect(prewarmFamilies).toContain('nlh');
      for (const stage of ['preflop', 'flop', 'turn', 'river']) {
        expect(
          opponentHudSnapshotField(
            { gameVariant: 'nlh', gameMode: 'cash', stage, players: three, bigBlind: 2 },
            U(1),
            T0
          ).opponentHud?.family,
          stage
        ).toBe('nlh');
      }
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'plo5', gameMode: 'cash', stage: 'flop', players: three, bigBlind: 2 },
          U(1),
          T0
        )
      ).toEqual({});
      expect(
        opponentHudSnapshotField(
          {
            gameVariant: 'nlh',
            gameMode: 'tournament',
            stage: 'flop',
            players: three,
            bigBlind: 200,
          },
          U(1),
          T0
        )
      ).toEqual({});

      // 3. NLH tournament consumer active: attaches NLH tournament preflop/flop/turn/river (never PLO tournament or NLH cash).
      armOpponentHudFromSwitch({
        status: 'ok',
        config: {
          version: 2,
          style: { version: 1, options: {} },
          options: {
            omahaOpponentLifetimeHud: 'off',
            holdemTournamentPostflopParityIsPriced: 'on_shadow',
          },
        },
      });
      expect(store.armed()).toBe(true);
      expect(store.nlhTournamentConsumer()).toBe(true);
      for (const stage of ['preflop', 'flop', 'turn', 'river']) {
        expect(
          opponentHudSnapshotField(
            { gameVariant: 'nlh', gameMode: 'tournament', stage, players: three, bigBlind: 200 },
            U(1),
            T0
          ).opponentHud?.family,
          `tourney-${stage}`
        ).toBe('nlh');
      }
      expect(
        opponentHudSnapshotField(
          {
            gameVariant: 'plo5',
            gameMode: 'tournament',
            stage: 'flop',
            players: three,
            bigBlind: 200,
          },
          U(1),
          T0
        )
      ).toEqual({});
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'nlh', gameMode: 'cash', stage: 'flop', players: three, bigBlind: 2 },
          U(1),
          T0
        )
      ).toEqual({});

      // 4. Active split trial arms NLH tournament HUD even when switch row is 'off', and disarms when trial clears.
      armOpponentHudFromSwitch({
        status: 'ok',
        config: {
          version: 2,
          style: { version: 1, options: {} },
          options: { omahaOpponentLifetimeHud: 'off' },
        },
      });
      expect(store.armed()).toBe(false);
      armOpponentHudFromTrial('holdemTournamentShortStackAndBountyIsPriced');
      expect(store.armed()).toBe(true);
      expect(store.nlhTournamentConsumer()).toBe(true);
      expect(
        opponentHudSnapshotField(
          {
            gameVariant: 'nlh',
            gameMode: 'tournament',
            stage: 'preflop',
            players: three,
            bigBlind: 200,
          },
          U(1),
          T0
        ).opponentHud?.family
      ).toBe('nlh');
      armOpponentHudFromTrial(null);
      expect(store.armed()).toBe(false);
    } finally {
      setOpponentHudStoreForTest(null);
      store.stop();
    }
  });
});
