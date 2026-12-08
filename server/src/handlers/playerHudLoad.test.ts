/**
 * THE SMARTER HUD: ENGINE LOAD AND PHONE DATA (2026-12-05, lane 1). A deterministic benchmark that guards against
 * regressions; the method and the measured numbers are in docs/player-hud/LOAD.md.
 *
 * A busy nine-seat table, played hand after hand, with 1, 5 and 9 seated viewers who hold HUD access, in cash and in
 * tournament. Per hand it measures, through the REAL code (the format and versus recorder of
 * services/playerHud/PlayerHudFormatStore.ts and the request handlers of handlers/playerHud.ts; only the database,
 * the session and the request body are stood in for):
 *
 *   recorder   the engine CPU to count one accepted hand into every format profile and every (viewer, opponent)
 *              versus pair;
 *   plates     the engine CPU to answer POST /hud/table once for every viewer (the client asks once per hand), and
 *              the bytes of each answer (what a phone downloads per hand);
 *   popup      the engine CPU and bytes of one POST /hud/player (a tap on a seat).
 *
 * The CPU budgets are about three times what was measured on the build box and the byte budgets a quarter over the
 * measured (deterministic) sizes (LOAD.md), so a real regression (a second parse per hand, a packet that grows by a
 * third, a pass over every pair per request) fails here and ordinary machine noise does not. Each figure is the best of several rounds, which is what the machine can do rather than what a busy
 * neighbour left it.
 */
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockReq, mockRes } from './_testHelpers.js';

vi.mock('../http/auth.js', () => ({ authenticateRequest: vi.fn() }));
vi.mock('../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import { handlePlayerHudPlayer, handlePlayerHudTable, type PlayerHudDeps } from './playerHud.js';
import {
  HUD_STATS,
  emptyHudProfile,
  type OpponentHudProfile,
} from '../engine/opponentHud/OpponentHudProfile.js';
import type { HudPriors } from '../engine/opponentHud/OpponentHud.js';
import { PlayerHudEntitlement } from '../services/playerHud/PlayerHudEntitlement.js';
import { fixtureRow, U, type FixtureAct } from '../services/playerHud/PlayerHudFormatFixtures.js';
import {
  PlayerHudFormatStore,
  type PlayerHudSaveRow,
  type PlayerHudStoredRow,
} from '../services/playerHud/PlayerHudFormatStore.js';
import type { PlayerHudTablePacket } from '../services/playerHud/PlayerHudContract.js';
import type { PlayerHudTableRecord } from '../services/playerHud/PlayerHudTable.js';

/**
 * The budgets (docs/player-hud/LOAD.md). CPU: about three times the worst figure measured on the build box, so a
 * slower runner passes and a real regression does not. Bytes are deterministic (the same fixture gives the same
 * answer on every machine), so their budget is the measured size plus a quarter: a packet that grows by a third
 * fails here.
 */
const LOAD_BUDGET = {
  /** recorder CPU per accepted hand (measured worst 0.58 ms since wave 3, nine viewers: 72 versus pairs, nine format, nine position and
   *  nine today profiles; 0.37 ms before them) */
  recorderMsPerHand: 1.2,
  /** plates CPU per hand, per viewer (measured worst 0.17 ms) */
  platesMsPerViewer: 0.5,
  /** one popup (measured worst 0.15 ms with By Position and Today) */
  popupMs: 0.4,
  /** bytes of one /hud/table answer, eight opponents with four plate statistics each (measured 3,412) */
  platesBytes: 4_300,
  /** Six requested statistics for eight opponents, measured at 4,702 bytes. */
  seatBoxBytes: 5_900,
  /** bytes of one /hud/player answer, every group with Versus You, By Position and Today (measured 5,203) */
  popupBytes: 5_600,
} as const;

const SEATS = 9;
const NOW = 1_800_000_000_000;

/** a seasoned regular: every registered statistic has evidence, lifetime and recent */
function seasoned(user: string): OpponentHudProfile {
  const p = emptyHudProfile(user, 'nlh');
  p.hands = 4_000;
  p.wm = NOW;
  p.recAt = NOW;
  for (const [i, stat] of HUD_STATS.entries()) {
    p.life[stat] = [400 + i, 120 + (i % 50)];
    p.rec[stat] = [40, 12 + (i % 9)];
  }
  return p;
}
const PRIORS: HudPriors = Object.fromEntries(HUD_STATS.map((s) => [s, [0.3, 20]]));

/**
 * One nine-handed hand, rotating the button: blinds, an open, a three-bet or a call, a flop continuation bet that is
 * called or folded to, and a showdown. Deterministic.
 */
function nineHanded(id: number, tournament: number | null): Record<string, unknown> {
  const seat = (k: number) => ((id + k) % SEATS) + 1;
  const btn = seat(0);
  const sb = seat(1);
  const bb = seat(2);
  const open = seat(3);
  const threeBet = seat(3 + (id % 5) + 1);
  const stacks: Record<number, number> = {};
  for (let s = 1; s <= SEATS; s++) stacks[s] = 10_000;
  const acts: FixtureAct[] = [
    [sb, 'sb', 50],
    [bb, 'bb', 100],
    [open, 'raise', 300],
  ];
  for (let k = 4; k < SEATS + 3; k++) {
    const s = seat(k);
    if (s === open) continue;
    if (s === threeBet && id % 2 === 0) acts.push([s, 'raise', 900]);
    else if (s === threeBet) acts.push([s, 'call', s === sb ? 250 : s === bb ? 200 : 300]);
    else acts.push([s, 'fold']);
  }
  if (id % 2 === 0) acts.push([open, 'call', 600]);
  const [first, second] = [open, threeBet].sort(
    (a, b) => ((a - btn - 1 + SEATS) % SEATS) - ((b - btn - 1 + SEATS) % SEATS)
  );
  acts.push(['flop'], [first, 'check'], [second, 'bet', 600]);
  if (id % 3 === 0) acts.push([first, 'fold']);
  else acts.push([first, 'call', 600], ['turn'], [first, 'check'], [second, 'check'], ['river']);
  if (id % 3 !== 0) acts.push([first, 'check'], [second, 'check']);
  return fixtureRow({
    id,
    tournament,
    button: btn,
    stacks,
    acts,
    board: ['2c', '7d', '9h', 'Ks', '3c'],
    showdown: id % 3 === 0 ? [] : [first, second],
    winners: id % 3 === 0 ? [second] : [id % 2 === 0 ? first : second],
  });
}

class MemTable {
  rows = new Map<string, { rev: number; profile: unknown }>();
  deps = {
    read: async (keys: string[]): Promise<PlayerHudStoredRow[]> =>
      keys
        .filter((k) => this.rows.has(k))
        .map((k) => ({ k, rev: this.rows.get(k)!.rev, profile: this.rows.get(k)!.profile })),
    upsert: async (rows: PlayerHudSaveRow[]): Promise<string[]> => {
      for (const r of rows) this.rows.set(r.k, { rev: r.base_rev + 1, profile: r.profile });
      return [];
    },
  };
}

interface Bench {
  store: PlayerHudFormatStore;
  deps: PlayerHudDeps;
  table: PlayerHudTableRecord;
  viewers: string[];
}

let open: PlayerHudFormatStore[] = [];
afterEach(() => {
  for (const s of open) s.setArmed(false);
  open = [];
});

function bench(viewerCount: number, format: 'cash' | 'tournament'): Bench {
  const users = Array.from({ length: SEATS }, (_, i) => U(i + 1));
  const viewers = users.slice(0, viewerCount);
  const store = new PlayerHudFormatStore({
    format: new MemTable().deps,
    versus: new MemTable().deps,
    // by position and today (wave 3): counted on every hand and served in every popup
    extra: new MemTable().deps,
    now: () => NOW,
    peekTournamentGroup: () => 'tournament',
  });
  store.setArmed(true);
  open.push(store);
  const entitled = new Set(viewers);
  store.setEntitled((u) => entitled.has(u));
  const profiles = new Map(users.map((u) => [u, seasoned(u)]));
  const table: PlayerHudTableRecord = {
    variant: 'nlh',
    tournament: format === 'tournament',
    tournamentRow: null,
    seatedUserIds: users,
    handCount: 1,
  };
  const entitlement = new PlayerHudEntitlement({
    now: () => NOW,
    readMembership: async () => ({ is_vip: true, vip_tier: 'lifetime', vip_expires_at: null }),
    meterUsage: () => undefined,
  });
  const deps: PlayerHudDeps = {
    gameServer: { playerHudTable: (id) => (id === 't1' ? table : null) },
    store: {
      warm: () => undefined,
      profile: (u) => profiles.get(u) ?? null,
      familyPriors: () => PRIORS,
    },
    entitlement,
    formats: {
      noteEntitledViewer: (v) => store.noteEntitledViewer(v),
      warm: (u, f, fmt, v) => store.warm(u, f, fmt, v),
      formatSeatStats: (u, f, fmt, size) => store.formatSeatStats(u, f, fmt, size),
      formatHands: (u, f, fmt) => store.formatHands(u, f, fmt),
      versusStats: (v, o, f) => store.versusStats(v, o, f),
      positionStats: (u, f) => store.positionStats(u, f),
      todayStats: (u, f) => store.todayStats(u, f),
    },
    rollout: () => 2,
    betaList: { has: async () => true },
    noteBetaServed: () => undefined,
    rateLimit: () => true,
    now: () => NOW,
  };
  return { store, deps, table, viewers };
}

async function ask(
  handler: typeof handlePlayerHudTable,
  deps: PlayerHudDeps,
  viewer: string,
  body: object
): Promise<string> {
  vi.mocked(authenticateRequest).mockResolvedValue({ userId: viewer } as never);
  vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
  const { res, captured } = mockRes();
  await handler(mockReq(), res, deps);
  if (captured.statusCode !== 200)
    throw new Error(`status ${captured.statusCode}: ${captured.body}`);
  return captured.body ?? '';
}

const cpuMs = (): number => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};

interface Measured {
  recorderMsPerHand: number;
  platesMsPerViewer: number;
  popupMs: number;
  platesBytes: number;
  popupBytes: number;
  /** the last answers, as sent */
  last: { plates: string; popup: string };
}

/** Play `hands` hands; after each, every viewer asks for the plates and one viewer taps one seat. */
async function play(b: Bench, format: 'cash' | 'tournament', hands: number, from: number) {
  let recorder = 0;
  let plates = 0;
  let popup = 0;
  let platesBytes = 0;
  let popupBytes = 0;
  let last: Measured['last'];
  for (let h = from; h < from + hands; h++) {
    const row = nineHanded(h, format === 'tournament' ? 1 : null);
    let t = cpuMs();
    b.store.onAcceptedHand(row);
    recorder += cpuMs() - t;
    b.table.handCount = h;
    // let any started load settle before the requests (a real table has seconds between hands)
    await Promise.resolve();
    t = cpuMs();
    for (const viewer of b.viewers)
      platesBytes = Math.max(
        platesBytes,
        Buffer.byteLength(await ask(handlePlayerHudTable, b.deps, viewer, { tableId: 't1' }))
      );
    plates += cpuMs() - t;
    // one viewer taps one other seat (rotating through both)
    const viewer = b.viewers[h % b.viewers.length];
    const pick = U((h % SEATS) + 1);
    const target = pick === viewer ? U(((h + 1) % SEATS) + 1) : pick;
    t = cpuMs();
    popupBytes = Math.max(
      popupBytes,
      Buffer.byteLength(
        await ask(handlePlayerHudPlayer, b.deps, viewer, { tableId: 't1', userId: target })
      )
    );
    popup += cpuMs() - t;
  }
  // the last hand's answers, read once more outside the timing: what a phone receives
  const shown = await ask(handlePlayerHudTable, b.deps, b.viewers[0], { tableId: 't1' });
  const tapped = await ask(handlePlayerHudPlayer, b.deps, b.viewers[0], {
    tableId: 't1',
    userId: b.viewers[0] === U(SEATS) ? U(1) : U(SEATS),
  });
  last = { plates: shown, popup: tapped };
  return {
    recorderMsPerHand: recorder / hands,
    platesMsPerViewer: plates / hands / b.viewers.length,
    popupMs: popup / hands,
    platesBytes,
    popupBytes,
    last,
  };
}

/** Best of `rounds` rounds of `hands` hands each, after a warm-up (the JIT and the profile loads). */
async function measure(
  viewers: number,
  format: 'cash' | 'tournament',
  rounds = 5,
  hands = 60
): Promise<Measured> {
  const b = bench(viewers, format);
  // warm-up: loads settle, the JIT compiles the hot paths
  await play(b, format, 40, 1);
  await new Promise((r) => setTimeout(r, 0));
  let best: Measured | null = null;
  for (let r = 0; r < rounds; r++) {
    const m = await play(b, format, hands, 100 + r * hands);
    best = best
      ? {
          recorderMsPerHand: Math.min(best.recorderMsPerHand, m.recorderMsPerHand),
          platesMsPerViewer: Math.min(best.platesMsPerViewer, m.platesMsPerViewer),
          popupMs: Math.min(best.popupMs, m.popupMs),
          platesBytes: Math.max(best.platesBytes, m.platesBytes),
          popupBytes: Math.max(best.popupBytes, m.popupBytes),
          last: m.last,
        }
      : m;
  }
  return best!;
}

describe('the Smarter HUD under a busy nine-seat table', () => {
  for (const format of ['cash', 'tournament'] as const)
    for (const viewers of [1, 5, 9])
      it(`${format}, ${viewers} viewer(s): CPU per hand and bytes per viewer stay inside the budget`, async () => {
        const m = await measure(viewers, format);
        const plates = JSON.parse(m.last.plates) as { seats: Record<string, unknown> };
        const popup = JSON.parse(m.last.popup) as {
          groups: { id: string }[];
          byPosition?: unknown[];
          today?: { hands: number };
        };
        const gz = (s: string) => gzipSync(Buffer.from(s)).length;
        // the line LOAD.md was written from
        console.log(
          `[hud-load] ${format} viewers=${viewers} recorder=${m.recorderMsPerHand.toFixed(3)}ms/hand ` +
            `plates=${m.platesMsPerViewer.toFixed(3)}ms/viewer/hand popup=${m.popupMs.toFixed(3)}ms ` +
            `platesBytes=${m.platesBytes} (gzip ${gz(m.last.plates)}) popupBytes=${m.popupBytes} (gzip ${gz(m.last.popup)})`
        );
        // every opponent is served (the loads settled), never the viewer, and Versus You is in the popup
        expect(Object.keys(plates.seats)).toHaveLength(SEATS - 1);
        expect(popup.groups.map((g) => g.id)).toContain('versusYou');
        // and By Position and Today (wave 3) are in it, under the same byte budget
        expect(popup.byPosition).toHaveLength(6);
        expect(popup.today?.hands).toBeGreaterThan(0);
        expect(m.recorderMsPerHand).toBeLessThan(LOAD_BUDGET.recorderMsPerHand);
        expect(m.platesMsPerViewer).toBeLessThan(LOAD_BUDGET.platesMsPerViewer);
        expect(m.popupMs).toBeLessThan(LOAD_BUDGET.popupMs);
        expect(m.platesBytes).toBeLessThan(LOAD_BUDGET.platesBytes);
        expect(m.popupBytes).toBeLessThan(LOAD_BUDGET.popupBytes);
      }, 60_000);

  it('serves concurrent six-stat boxes across tables and denies each signed-in spectator', async () => {
    const tableCount = 24;
    const ids = ['vpip', 'pfr', 'threeBet', 'af', 'cbetFlop', 'wtsd'];
    const { deps, table } = bench(SEATS, 'cash');
    const tables = new Map<string, PlayerHudTableRecord>();
    const requests: { tableId: string; viewer: string; seated: boolean }[] = [];
    for (let i = 0; i < tableCount; i++) {
      const tableId = `full-ring-${i}`;
      const seatedUserIds = Array.from({ length: SEATS }, (_, n) => U(i * SEATS + n + 1));
      tables.set(tableId, { ...table, seatedUserIds, tournament: i % 2 === 1 });
      for (const viewer of seatedUserIds) requests.push({ tableId, viewer, seated: true });
      // A VIP at the next table watches this one. Concurrent requests must retain their own identity.
      requests.push({ tableId, viewer: U(((i + 1) % tableCount) * SEATS + 1), seated: false });
    }
    deps.gameServer.playerHudTable = (id) => tables.get(id) ?? null;
    const pending = new Set<string>();
    const profiles = new Map<string, OpponentHudProfile>();
    deps.store.profile = (id) => profiles.get(id) ?? null;
    deps.store.warm = (users) => users.forEach((id) => pending.add(id));

    const sessions = new WeakMap<ReturnType<typeof mockReq>, { userId: string; body: string }>();
    vi.mocked(authenticateRequest).mockImplementation(async (req) => ({
      userId: sessions.get(req)!.userId,
    }));
    vi.mocked(readBody).mockImplementation(async (req) => sessions.get(req)!.body);
    const burst = () =>
      Promise.all(
        requests.map(async ({ tableId, viewer }) => {
          const req = mockReq();
          sessions.set(req, { userId: viewer, body: JSON.stringify({ tableId, plate: ids }) });
          const { res, captured } = mockRes();
          await handlePlayerHudTable(req, res, deps);
          return captured;
        })
      );

    for (const phase of ['cold', 'warm'] as const) {
      const start = performance.now();
      const responses = await burst();
      const elapsedMs = performance.now() - start;
      let maxBytes = 0;
      for (const [i, { tableId, viewer, seated }] of requests.entries()) {
        const { body, statusCode } = responses[i];
        if (!seated) {
          expect(statusCode).toBe(403);
          expect(JSON.parse(body!)).toEqual({
            success: false,
            error: 'Only Seated Players Can See This',
          });
          continue;
        }
        expect(statusCode).toBe(200);
        const packet: PlayerHudTablePacket = JSON.parse(body!);
        expect(packet.tableId).toBe(tableId);
        const expected =
          phase === 'cold' ? [] : tables.get(tableId)!.seatedUserIds.filter((u) => u !== viewer);
        expect(Object.keys(packet.seats).sort()).toEqual(expected.sort());
        for (const seat of Object.values(packet.seats)) {
          expect(seat.hands).toBe(500);
          expect(seat.plate.map((s) => s.id)).toEqual(ids);
          expect(seat.plate.every((s) => s.n <= 200)).toBe(true);
        }
        maxBytes = Math.max(maxBytes, Buffer.byteLength(body!));
      }
      // Deterministic bytes are a regression gate; shared runner wall time is diagnostic.
      expect(maxBytes).toBeLessThan(LOAD_BUDGET.seatBoxBytes);
      console.log(
        `[hud-six-stat-burst] ${phase} tables=${tableCount} seated=${tableCount * SEATS} watching=${tableCount} ms=${elapsedMs.toFixed(1)} maxBytes=${maxBytes}`
      );
      if (phase === 'cold') {
        expect(pending.size).toBe(tableCount * SEATS);
        for (const id of pending) profiles.set(id, seasoned(id));
      }
    }
  });
});
