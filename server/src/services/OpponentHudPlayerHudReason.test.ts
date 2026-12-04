/**
 * THE LIFETIME PROFILE STORE'S SECOND ARMING REASON (2026-12-03, lane ENGINE-FIX, review M5).
 *
 * The Smarter HUD shows numbers from the lifetime profiles. Those were loaded and kept up to date only while the
 * Horse option omahaOpponentLifetimeHud read on, so a paid feature silently depended on a Horse strategy switch,
 * and every HUD request for a cold profile was recorded as a Horse seat event.
 *
 * The store now has two reasons to maintain profiles. This file pins what the second one may and may not do:
 *   1. it loads, updates and saves profiles exactly as the Horse reason does;
 *   2. it turns on NO decision consumer: with the Horse option off a decision gets no packet, whatever the HUD
 *      reason reads;
 *   3. with the Horse option ON, a Horse decision's input is identical whether the HUD reason is on or off, through
 *      the same sequence of seat events, hands, HUD reads and decisions;
 *   4. a HUD read of a cold profile has its own event name, never enters the 15-second readiness clock, the
 *      ready-latency record or the late counter, and does nothing at all while the Horse reason is armed;
 *   5. (review 2026-12-03) with the Horse reason OFF, the seat, hand, move, lightning and boot events the HUD reason
 *      still maintains profiles on are counted under opponent_hud_maintain_* only: no Horse-graded
 *      opponent_hud_event_* / opponent_hud_ready_* counter, no `asked`, no ready latency; with the Horse reason ON the
 *      Horse telemetry is exactly what it was;
 *   6. (review 2026-12-03) the record and deltas takeParsedHand hands over are deep-frozen: the taker cannot change
 *      what the ring later replays into a load.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
} from '../engine/BrainTelemetry.js';
import {
  HUD_PLAYER_HUD_EVENT,
  HUD_READY_DEADLINE_MS,
  OpponentHudStore,
  armOpponentHudForPlayerHud,
  armOpponentHudFromSwitch,
  opponentHudOnAcceptedHand,
  opponentHudSnapshotField,
  playerHudSaveAlert,
  setOpponentHudAlertSink,
  setOpponentHudStoreForTest,
  takeOpponentHudParsedHand,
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

function row(id: number, a: number, b: number, at = T0 + id * 1000, variant = 'plo5') {
  return {
    id: H(id),
    created_at: new Date(at).toISOString(),
    game_variant: variant,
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
function lifetime(user: number, n: number, family = 'plo5'): HudStoredRow {
  const p = emptyHudProfile(U(user), family as 'plo5');
  for (let i = 0; i < n; i++)
    applyHudHand(
      p,
      handRecordFromRow(
        row(10_000 + i, user, 99, T0 - 86_400_000 + i * 1000, family)
      ) as HudHandRecord
    );
  return { user_id: U(user), family, version: 1, hands: p.hands, wm_ms: p.wm, profile: p };
}
function world(seed: [string, HudStoredRow][] = [], recentRows: HudStoredRow[] = []) {
  const stored = new Map<string, HudStoredRow>(seed);
  for (const family of ['plo5', 'plo4', 'nlh'])
    if (!stored.has(`${family}|*`))
      stored.set(`${family}|*`, {
        user_id: '*',
        family,
        version: 1,
        hands: 0,
        wm_ms: T0,
        profile: { family: {}, stakes: {} },
      });
  let now = T0;
  const reads: string[][] = [];
  const upserts: object[][] = [];
  const deps: OpponentHudStoreDeps = {
    async read(ids, family) {
      reads.push(ids.map((u) => `${family}|${u}`));
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent(family, _since, after) {
      // the boot prewarm's page: every recent row of the family, once
      return after === null ? recentRows.filter((r) => r.family === family) : [];
    },
    async upsert(rows) {
      upserts.push(rows);
      for (const r of rows as { user_id: string; family: string }[])
        stored.set(`${r.family}|${r.user_id}`, {
          ...(r as unknown as HudStoredRow),
          rev: (stored.get(`${r.family}|${r.user_id}`)?.rev ?? 0) + 1,
        });
      return [];
    },
    now: () => now,
  };
  return {
    store: new OpponentHudStore(deps),
    stored,
    reads,
    upserts,
    tick: (ms: number) => {
      now += ms;
    },
    profileReads: () => reads.flat().filter((k) => !k.endsWith('|*') && !k.endsWith('|#sync')),
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 6; i++) await flush();
};
const packet = (store: OpponentHudStore, opponents: number[], atMs = T0) =>
  store.packetFor({
    family: 'plo5',
    cash: true,
    heroId: U(9),
    opponentIds: opponents.map(U),
    street: 'flop',
    atMs,
    bigBlind: 2,
  });
const snapshot = (opponents: number[], atMs = T0) =>
  opponentHudSnapshotField(
    {
      gameVariant: 'plo5',
      gameMode: 'cash',
      stage: 'flop',
      bigBlind: 2,
      players: [{ user_id: U(9) }, ...opponents.map((n) => ({ user_id: U(n) }))],
    },
    U(9),
    atMs
  );
const switchReading = (on: boolean) => ({
  status: 'ok',
  config: {
    version: 2,
    style: { version: 1, options: {} },
    options: on ? { omahaOpponentLifetimeHud: 'on' } : {},
  },
});
/** the counters fired since the last call, by name */
const fired = (): Record<string, number> =>
  Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));

afterEach(() => {
  setOpponentHudStoreForTest(null);
  setOpponentHudAlertSink(null);
  disarmBrainTelemetryForTest();
  drainFires();
});

describe('the player HUD reason maintains the profiles and turns on no Horse decision consumer', () => {
  it('HUD reason on, Horse option off: profiles are loaded and updated; no decision gets a packet', async () => {
    const w = world([[`plo5|${U(1)}`, lifetime(1, 30)]]);
    setOpponentHudStoreForTest(w.store);
    w.store.setNlhRiverConsumer(true);
    w.store.setNlhTurnConsumer(true);
    expect([w.store.armed(), w.store.maintaining(), w.store.playerHudReason()]).toEqual([
      false,
      false,
      false,
    ]);
    w.store.setPlayerHudReason(true);
    await settle();
    // armed for DECISIONS is still false; the profiles are being maintained
    expect([w.store.armed(), w.store.maintaining(), w.store.playerHudReason()]).toEqual([
      false,
      true,
      true,
    ]);
    // a seat event loads profiles exactly as before
    w.store.warm([U(1), U(2)], 'plo5', 'sit');
    await settle();
    expect(w.store.profile(U(1), 'plo5')?.hands).toBe(30);
    expect(w.store.profile(U(2), 'plo5')?.hands).toBe(0);
    // an accepted hand updates them
    expect(w.store.onAcceptedHand(row(1, 1, 2))).toBe(2);
    expect(w.store.profile(U(1), 'plo5')?.hands).toBe(31);
    // and is saved by the same save
    await w.store.persist();
    expect(w.upserts.flat().length).toBeGreaterThan(0);
    // NO decision consumer: no packet from the store, none from the snapshot field, no NLH consumer
    expect(packet(w.store, [1, 2])).toEqual({});
    expect(snapshot([1, 2])).toEqual({});
    expect([w.store.nlhRiverConsumer(), w.store.nlhTurnConsumer()]).toEqual([false, false]);
  });

  it('Horse option off: the decision input is {} whether the HUD reason is on or off, through the same events', async () => {
    const run = async (hudReason: boolean) => {
      const w = world([[`plo5|${U(1)}`, lifetime(1, 30)]]);
      setOpponentHudStoreForTest(w.store);
      const out: unknown[] = [];
      if (hudReason) armOpponentHudForPlayerHudOn(w.store);
      armOpponentHudFromSwitch(switchReading(false));
      await settle();
      w.store.warm([U(1), U(2)], 'plo5', 'sit');
      await settle();
      out.push(snapshot([1, 2]), packet(w.store, [1, 2]));
      opponentHudOnAcceptedHand(row(1, 1, 2));
      w.store.warm([U(3)], 'plo5', HUD_PLAYER_HUD_EVENT);
      await settle();
      out.push(snapshot([1, 2, 3], T0 + 5000), packet(w.store, [1, 2, 3], T0 + 5000));
      return JSON.stringify(out);
    };
    const off = await run(false);
    expect(off).toBe(JSON.stringify([{}, {}, {}, {}]));
    expect(await run(true)).toBe(off);
  });

  it('Horse option ON: every decision input is byte-identical with the HUD reason on and off', async () => {
    const run = async (hudReason: boolean, hudReads: boolean) => {
      const w = world([
        [`plo5|${U(1)}`, lifetime(1, 30)],
        [`plo5|${U(3)}`, lifetime(3, 12)],
      ]);
      setOpponentHudStoreForTest(w.store);
      const out: unknown[] = [];
      if (hudReason) armOpponentHudForPlayerHudOn(w.store);
      armOpponentHudFromSwitch(switchReading(true));
      await settle();
      // a decision before any seat event: every opponent missing (the population prior serves)
      out.push(snapshot([1, 2, 3]));
      // the HUD asks for a cold profile BEFORE the seat event that would load it
      if (hudReads) w.store.warm([U(1), U(2), U(3)], 'plo5', HUD_PLAYER_HUD_EVENT);
      await settle();
      out.push(snapshot([1, 2, 3], T0 + 100));
      // the seat event
      w.store.warm([U(1), U(2)], 'plo5', 'sit');
      await settle();
      out.push(snapshot([1, 2, 3], T0 + 200));
      // hands, HUD reads in between, decisions on every street
      for (let h = 1; h <= 6; h++) {
        opponentHudOnAcceptedHand(row(h, 1, 2));
        if (hudReads) w.store.warm([U(1), U(2), U(3), U(4)], 'plo5', HUD_PLAYER_HUD_EVENT);
        await settle();
        out.push(snapshot([1, 2, 3, 4], T0 + h * 1000));
      }
      // an opponent nobody warmed, asked for long ago by a decision: the late counter and the clock
      w.tick(HUD_READY_DEADLINE_MS + 1);
      out.push(snapshot([1, 2, 5], T0 + 60_000));
      await settle();
      out.push(snapshot([1, 2, 5], T0 + 61_000));
      return {
        inputs: JSON.stringify(out),
        latencies: w.store.readyLatencies.length,
        reads: w.profileReads(),
      };
    };
    const base = await run(false, false);
    expect(base.inputs).toContain('"opp"');
    // the reason alone changes nothing
    const reason = await run(true, false);
    expect(reason.inputs).toBe(base.inputs);
    // the reason with HUD reads in the middle of everything changes nothing either: not a decision input, not
    // which profiles were read from the database, not the readiness record
    const reads = await run(true, true);
    expect(reads.inputs).toBe(base.inputs);
    expect(reads.reads).toEqual(base.reads);
    expect(reads.latencies).toBe(base.latencies);
    // and HUD reads with only the Horse reason armed are the same no-op
    const horseOnly = await run(false, true);
    expect(horseOnly.inputs).toBe(base.inputs);
    expect(horseOnly.reads).toEqual(base.reads);
  });

  it('switching the Horse option off while the HUD reason holds keeps the profiles and stops the packets at once', async () => {
    const w = world([[`plo5|${U(1)}`, lifetime(1, 30)]]);
    setOpponentHudStoreForTest(w.store);
    armOpponentHudForPlayerHudOn(w.store);
    armOpponentHudFromSwitch(switchReading(true));
    await settle();
    w.store.warm([U(1)], 'plo5', 'sit');
    await settle();
    expect(snapshot([1]).opponentHud).toBeDefined();
    armOpponentHudFromSwitch(switchReading(false));
    await settle();
    expect(snapshot([1])).toEqual({});
    // not dropped: the HUD still reads it
    expect(w.store.profile(U(1), 'plo5')?.hands).toBe(30);
    // the HUD reason withdrawn too: saved once and dropped, as "off" always was
    w.store.setPlayerHudReason(false);
    await settle();
    expect(w.store.maintaining()).toBe(false);
    expect(w.store.profile(U(1), 'plo5')).toBeNull();
    // the Horse reason alone still arms and disarms as before
    w.store.setArmed(true);
    await settle();
    expect([w.store.armed(), w.store.maintaining()]).toEqual([true, true]);
    w.store.setArmed(false);
    await settle();
    expect([w.store.armed(), w.store.maintaining()]).toEqual([false, false]);
  });
});

describe('a HUD read of a cold profile is not a Horse seat event', () => {
  it('HUD reason only: it loads the profile under its own counter and stays out of the readiness metrics', async () => {
    enableBrainTelemetry();
    drainFires();
    const w = world([[`plo5|${U(1)}`, lifetime(1, 30)]]);
    w.store.setPlayerHudReason(true);
    await settle();
    drainFires();
    w.store.warm([U(1), U(2)], 'plo5', HUD_PLAYER_HUD_EVENT);
    await settle();
    expect(HUD_PLAYER_HUD_EVENT).toBe('hud');
    expect(w.store.profile(U(1), 'plo5')?.hands).toBe(30);
    const fires = fired();
    const names = Object.keys(fires);
    expect(fires.opponent_hud_player_hud_read).toBe(1);
    // no Horse event of any name, and no ready-latency bucket (overall or per event)
    expect(names.filter((n) => n.startsWith('opponent_hud_event_'))).toEqual([]);
    expect(names.filter((n) => n.startsWith('opponent_hud_ready_'))).toEqual([]);
    expect(w.store.readyLatencies).toEqual([]);
  });

  it('a HUD read never starts the 15-second clock: a later decision is "missing", not "late", and no alert fires', async () => {
    enableBrainTelemetry();
    const raised: string[] = [];
    // a database that never answers: the profile stays cold
    let clock = T0;
    const hang = new OpponentHudStore({
      read: (ids) =>
        ids.includes('*') ? Promise.resolve([]) : new Promise<HudStoredRow[]>(() => undefined),
      recent: async () => [],
      upsert: async () => [],
      alert: (name, firing) => {
        if (firing) raised.push(name);
      },
      now: () => clock,
    });
    hang.setPlayerHudReason(true);
    hang.setArmed(true);
    await settle();
    // with the Horse reason armed a HUD read does nothing at all
    drainFires();
    hang.warm([U(7)], 'plo5', HUD_PLAYER_HUD_EVENT);
    expect(fired()).toEqual({});
    // HUD reason alone: it asks, and a decision made 16 seconds later (after the Horse option comes on) is not late
    hang.setArmed(false);
    await settle();
    hang.setPlayerHudReason(true);
    await settle();
    hang.warm([U(8)], 'plo5', HUD_PLAYER_HUD_EVENT);
    hang.setArmed(true);
    await settle();
    // sixteen seconds pass with the profile still cold
    clock += HUD_READY_DEADLINE_MS + 1000;
    drainFires();
    const f = hang.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [U(8)],
      street: 'flop',
      atMs: clock,
    });
    expect(f.opponentHud).toBeDefined();
    const fires = fired();
    expect(fires.opponent_hud_packet_opponent_missing).toBe(1);
    expect(fires.opponent_hud_packet_opponent_late).toBeUndefined();
    hang.tickAlerts();
    expect(raised).not.toContain('OpponentHudProfileLate');
    // the control: a profile a Horse SEAT event asked for sixteen seconds ago IS late (the clock still works)
    hang.warm([U(10)], 'plo5', 'sit');
    clock += HUD_READY_DEADLINE_MS + 1000;
    hang.packetFor({
      family: 'plo5',
      cash: true,
      heroId: U(9),
      opponentIds: [U(10)],
      street: 'flop',
      atMs: clock,
    });
    expect(fired().opponent_hud_packet_opponent_late).toBe(1);
  });
});

describe('the module functions the player HUD uses', () => {
  it('the lifetime store hands over the record it parsed, once, by hand id', async () => {
    const w = world();
    setOpponentHudStoreForTest(w.store);
    w.store.setPlayerHudReason(true);
    await settle();
    opponentHudOnAcceptedHand(row(5, 1, 2));
    expect(takeOpponentHudParsedHand(H(6))).toBeNull();
    // a wrong id consumed it: the caller parses for itself
    expect(takeOpponentHudParsedHand(H(5))).toBeNull();
    opponentHudOnAcceptedHand(row(7, 1, 2));
    const parsed = takeOpponentHudParsedHand(H(7));
    expect(parsed?.rec.id).toBe(H(7));
    expect(parsed?.rec.seats.map((s) => s.userId)).toEqual([U(1), U(2)]);
    expect(parsed?.deltas.map((d) => d.user).sort()).toEqual([U(1), U(2)]);
    expect(takeOpponentHudParsedHand(H(7))).toBeNull();
    // not maintaining: nothing was parsed, nothing is handed over
    w.store.setPlayerHudReason(false);
    await settle();
    opponentHudOnAcceptedHand(row(8, 1, 2));
    expect(takeOpponentHudParsedHand(H(8))).toBeNull();
  });

  it("a player HUD save failure reaches the same Production Alerts sink as the store's own conditions", () => {
    const got: [string, boolean, string][] = [];
    setOpponentHudAlertSink((name, firing, summary) => void got.push([name, firing, summary]));
    playerHudSaveAlert(true, 'cannot save');
    playerHudSaveAlert(false, 'saves again');
    expect(got).toEqual([
      ['OpponentHudPlayerHudSaveFailing', true, 'cannot save'],
      ['OpponentHudPlayerHudSaveFailing', false, 'saves again'],
    ]);
    // the name carries the prefix the alert classes already file under `stats`
    expect(got[0][0].startsWith('OpponentHud')).toBe(true);
    setOpponentHudAlertSink(() => {
      throw new Error('sink down');
    });
    expect(() => playerHudSaveAlert(true, 'x')).not.toThrow();
  });

  it('armOpponentHudForPlayerHud withdraws only its own reason', async () => {
    const w = world();
    setOpponentHudStoreForTest(w.store);
    w.store.setArmed(true);
    await settle();
    armOpponentHudForPlayerHud(false);
    await settle();
    expect([w.store.armed(), w.store.maintaining()]).toEqual([true, true]);
  });
});

/** the production call, on a test store (it also starts the store's unref'd timers, which stop() clears) */
function armOpponentHudForPlayerHudOn(store: OpponentHudStore): void {
  armOpponentHudForPlayerHud(true);
  store.stop();
}

describe('review 2026-12-03: Horse-graded telemetry stays Horse-only', () => {
  const horseNames = (names: string[]) =>
    names.filter((n) => n.startsWith('opponent_hud_event_') || n.startsWith('opponent_hud_ready_'));
  const maintainNames = (names: string[]) =>
    names.filter((n) => n.startsWith('opponent_hud_maintain_'));
  /** every event that warms a seat, then a hand, through the production module call */
  const events = async (w: ReturnType<typeof world>) => {
    w.store.warm([U(1), U(2)], 'plo5', 'sit');
    w.store.warm([U(3)], 'plo5', 'move');
    w.store.warm([U(4)], 'plo5', 'lightning');
    await settle();
    opponentHudOnAcceptedHand(row(1, 1, 5));
    await settle();
  };

  it('Horse OFF, HUD reason ON: seat, move, lightning, hand and boot events fire no Horse counter, no asked, no latency', async () => {
    enableBrainTelemetry();
    drainFires();
    const w = world([[`plo5|${U(1)}`, lifetime(1, 30)]], [lifetime(7, 5)]);
    setOpponentHudStoreForTest(w.store);
    armOpponentHudForPlayerHudOn(w.store);
    armOpponentHudFromSwitch(switchReading(false));
    await settle();
    await events(w);
    // the profiles were maintained: loaded, prewarmed at boot and updated by the hand
    expect(w.store.profile(U(1), 'plo5')?.hands).toBe(31);
    expect(w.store.profile(U(5), 'plo5')?.hands).toBe(1);
    expect(w.store.profile(U(7), 'plo5')?.hands).toBe(5);
    const names = Object.keys(fired());
    expect(horseNames(names)).toEqual([]);
    expect(names).not.toContain('opponent_hud_packet_opponent_late');
    expect(w.store.readyLatencies).toEqual([]);
    // the maintenance has its own names
    expect(names).toEqual(
      expect.arrayContaining([
        'opponent_hud_maintain_event_sit',
        'opponent_hud_maintain_event_move',
        'opponent_hud_maintain_event_lightning',
        'opponent_hud_maintain_event_hand',
        'opponent_hud_maintain_event_boot',
      ])
    );
    expect(names.some((n) => n.startsWith('opponent_hud_maintain_ready_ms_'))).toBe(true);
  });

  it('Horse ON: the Horse telemetry is the same with the HUD reason on or off, and no maintenance name fires', async () => {
    const run = async (hudReason: boolean) => {
      enableBrainTelemetry();
      drainFires();
      const w = world([[`plo5|${U(1)}`, lifetime(1, 30)]], [lifetime(7, 5)]);
      setOpponentHudStoreForTest(w.store);
      if (hudReason) armOpponentHudForPlayerHudOn(w.store);
      armOpponentHudFromSwitch(switchReading(true));
      await settle();
      await events(w);
      const fires = fired();
      const out = {
        horse: Object.fromEntries(
          horseNames(Object.keys(fires))
            .sort()
            .map((n) => [n, fires[n]])
        ),
        maintain: maintainNames(Object.keys(fires)),
        latencies: w.store.readyLatencies.length,
      };
      setOpponentHudStoreForTest(null);
      disarmBrainTelemetryForTest();
      return out;
    };
    const off = await run(false);
    // the Horse counters the store has always fired for these events
    expect(Object.keys(off.horse)).toEqual(
      expect.arrayContaining([
        'opponent_hud_event_boot',
        'opponent_hud_event_sit',
        'opponent_hud_event_move',
        'opponent_hud_event_lightning',
        'opponent_hud_event_hand',
        'opponent_hud_ready_boot_ms_le100',
        'opponent_hud_ready_sit_ms_le100',
        'opponent_hud_ready_ms_le100',
      ])
    );
    expect(off.latencies).toBeGreaterThan(0);
    expect(off.maintain).toEqual([]);
    expect(await run(true)).toEqual(off);
  });

  it('Horse switched off while a load it asked for is in flight: the late load records no Horse latency', async () => {
    enableBrainTelemetry();
    let release: (rows: HudStoredRow[]) => void = () => undefined;
    const store = new OpponentHudStore({
      read: (ids) =>
        ids.includes(U(1))
          ? new Promise<HudStoredRow[]>((r) => {
              release = r;
            })
          : Promise.resolve([]),
      recent: async () => [],
      upsert: async () => [],
      now: () => T0,
    });
    store.setPlayerHudReason(true);
    store.setArmed(true);
    await settle();
    store.warm([U(1)], 'plo5', 'sit');
    await settle();
    store.setArmed(false);
    drainFires();
    release([lifetime(1, 3)]);
    await settle();
    expect(store.profile(U(1), 'plo5')?.hands).toBe(3);
    const names = Object.keys(fired());
    expect(horseNames(names)).toEqual([]);
    expect(names.some((n) => n.startsWith('opponent_hud_maintain_ready_ms_'))).toBe(true);
    expect(store.readyLatencies).toEqual([]);
    store.stop();
  });
});

describe('review 2026-12-03: takeParsedHand hands over an immutable view', () => {
  it('the record and deltas are frozen; a taker cannot change what the ring later replays into a load', async () => {
    const w = world();
    setOpponentHudStoreForTest(w.store);
    w.store.setPlayerHudReason(true);
    await settle();
    opponentHudOnAcceptedHand(row(5, 1, 2));
    const parsed = takeOpponentHudParsedHand(H(5));
    expect(parsed).not.toBeNull();
    const rec = parsed!.rec as HudHandRecord;
    const deltas = parsed!.deltas as unknown as {
      user: string;
      instances: unknown[];
      shown: number;
    }[];
    for (const v of [
      rec,
      rec.seats,
      rec.seats[0],
      rec.actions,
      rec.actions[0],
      rec.showdown,
      rec.winners,
      rec.board,
    ])
      expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen(deltas)).toBe(true);
    expect(Object.isFrozen(deltas[0])).toBe(true);
    expect(Object.isFrozen(deltas[0].instances)).toBe(true);
    // every write a careless taker could make throws (modules are strict) and changes nothing
    expect(() => {
      (rec.seats as { userId: string }[])[0].userId = U(66);
    }).toThrow(TypeError);
    expect(() => (rec.actions as unknown[]).push({})).toThrow(TypeError);
    expect(() => (rec.seats as unknown[]).splice(0, 1)).toThrow(TypeError);
    expect(() => {
      (rec as { at: number }).at = 0;
    }).toThrow(TypeError);
    expect(() => {
      deltas[0].shown = 2;
    }).toThrow(TypeError);
    expect(() => deltas.pop()).toThrow(TypeError);
    // the ring replays the untouched hand into a cold player's load: both players dealt in count it once
    w.store.warm([U(1), U(2)], 'plo5', 'sit');
    await settle();
    expect(w.store.profile(U(1), 'plo5')?.hands).toBe(1);
    expect(w.store.profile(U(2), 'plo5')?.hands).toBe(1);
    expect(w.store.profile(U(66), 'plo5')).toBeNull();
  });
});
