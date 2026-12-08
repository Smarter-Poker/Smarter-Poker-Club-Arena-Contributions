/**
 * THE SMARTER HUD: ENGINE LOAD AND PHONE DATA (2026-12-05, lane 1). A deterministic benchmark that guards against
 * regressions; the method and the measured numbers are in docs/player-hud/LOAD.md.
 *
 * A busy nine-seat table, played hand after hand, with 1, 5 and 9 seated viewers who hold HUD access, in cash and in
 * tournament. Every viewer requests the current deal before its authoritative settlement. The benchmark uses the
 * real recorder and request handlers with an in-memory database and authenticated fixture sessions.
 *
 *   recorder   the engine CPU to count one accepted hand into every format profile and every (viewer, opponent)
 *              versus pair;
 *   plates     the engine CPU to answer POST /hud/table once for every viewer (the client asks once per hand), and
 *              the bytes of each answer (what a phone downloads per hand);
 *   popup      the engine CPU and bytes of one POST /hud/player (a tap on a seat).
 *
 * At nine viewers the recorder also updates 72 directed shared-hand profiles. The same table,
 * rounds and process-CPU method ran on the preceding revision. Results and budgets are in LOAD.md.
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
import {
  fixtureRow,
  T,
  U,
  type FixtureAct,
} from '../services/playerHud/PlayerHudFormatFixtures.js';
import {
  PlayerHudFormatStore,
  type PlayerHudSaveRow,
  type PlayerHudStoredRow,
} from '../services/playerHud/PlayerHudFormatStore.js';
import type { PlayerHudTableRecord } from '../services/playerHud/PlayerHudTable.js';

/** CPU times are process milliseconds. Byte ceilings apply to the maximum raw response over the run. */
const LOAD_BUDGET = {
  /** One viewer writes eight directed shared-hand samples. Keep the single-account rollout guard. */
  singleViewerRecorderMsPerHand: 1.2,
  /** Five or nine viewers write 40 or 72 directed samples. Peak measured after optimization: 2.34 ms. */
  multiViewerRecorderMsPerHand: 2.7,
  /** plates CPU per hand, per viewer (measured worst 0.17 ms) */
  platesMsPerViewer: 0.5,
  /** one popup (measured worst 0.15 ms with By Position and Today) */
  popupMs: 0.4,
  /** bytes of one /hud/table answer, eight opponents with four plate statistics each (measured 3,412) */
  platesBytes: 4_300,
  /** bytes of one /hud/player answer, every group with Versus You, By Position and Today (measured 5,203) */
  popupBytes: 5_600,
} as const;

const SEATS = 9;
const TABLE_ID = T(99);
const WARMUP_HANDS = 40;
const ROUNDS = 5;
const HANDS_PER_ROUND = 60;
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
  dealtUserIds: ReadonlySet<string>;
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
    observed: new MemTable().deps,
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
    gameServer: { playerHudTable: (id) => (id === TABLE_ID ? table : null) },
    store: {
      warm: () => undefined,
      profile: (u) => profiles.get(u) ?? null,
      familyPriors: () => PRIORS,
    },
    entitlement,
    formats: {
      admitObservedHand: (...args) => store.admitObservedHand(...args),
      observedProfile: (...args) => store.observedProfile(...args),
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
  return { store, deps, table, viewers, dealtUserIds: new Set(users) };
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
    const row = {
      ...nineHanded(h, format === 'tournament' ? 1 : null),
      table_id: TABLE_ID,
      hand_number: h,
    };
    b.table.handCount = h;
    // let any started load settle before the requests (a real table has seconds between hands)
    await Promise.resolve();
    let t = cpuMs();
    for (const viewer of b.viewers)
      platesBytes = Math.max(
        platesBytes,
        Buffer.byteLength(await ask(handlePlayerHudTable, b.deps, viewer, { tableId: TABLE_ID }))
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
        await ask(handlePlayerHudPlayer, b.deps, viewer, { tableId: TABLE_ID, userId: target })
      )
    );
    popup += cpuMs() - t;
    // Each viewer requested this hand through the route before its authoritative settlement.
    t = cpuMs();
    b.store.onAcceptedHand(row, null, b.dealtUserIds);
    recorder += cpuMs() - t;
  }
  // the last hand's answers, read once more outside the timing: what a phone receives
  const shown = await ask(handlePlayerHudTable, b.deps, b.viewers[0], { tableId: TABLE_ID });
  const tapped = await ask(handlePlayerHudPlayer, b.deps, b.viewers[0], {
    tableId: TABLE_ID,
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
async function measure(viewers: number, format: 'cash' | 'tournament'): Promise<Measured> {
  const b = bench(viewers, format);
  // warm-up: loads settle, the JIT compiles the hot paths
  await play(b, format, WARMUP_HANDS, 1);
  await new Promise((r) => setTimeout(r, 0));
  let best: Measured | null = null;
  for (let r = 0; r < ROUNDS; r++) {
    const m = await play(b, format, HANDS_PER_ROUND, 100 + r * HANDS_PER_ROUND);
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
        const plates = JSON.parse(m.last.plates) as {
          viewerId: string;
          opponentSampleScope: string;
          seats: Record<string, { hands: number }>;
        };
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
        expect(plates).toMatchObject({ viewerId: U(1), opponentSampleScope: 'shared_dealt_hands' });
        expect(Object.keys(plates.seats)).toHaveLength(SEATS - 1);
        expect(Object.values(plates.seats).map((seat) => seat.hands)).toEqual(
          Array(SEATS - 1).fill(WARMUP_HANDS + ROUNDS * HANDS_PER_ROUND)
        );
        expect(popup.groups.map((g) => g.id)).toContain('versusYou');
        // and By Position and Today (wave 3) are in it, under the same byte budget
        expect(popup.byPosition).toHaveLength(6);
        expect(popup.today?.hands).toBeGreaterThan(0);
        expect(m.recorderMsPerHand).toBeLessThan(
          viewers === 1
            ? LOAD_BUDGET.singleViewerRecorderMsPerHand
            : LOAD_BUDGET.multiViewerRecorderMsPerHand
        );
        expect(m.platesMsPerViewer).toBeLessThan(LOAD_BUDGET.platesMsPerViewer);
        expect(m.popupMs).toBeLessThan(LOAD_BUDGET.popupMs);
        expect(m.platesBytes).toBeLessThan(LOAD_BUDGET.platesBytes);
        expect(m.popupBytes).toBeLessThan(LOAD_BUDGET.popupBytes);
      }, 60_000);
});
