/**
 * The Smarter HUD read endpoints (handlers/playerHud.ts): option off, session, rate limit, seated-only, locked,
 * vip, the trial countdown, a seat with no ready profile, the popup and the caller's own profile; (lane
 * ENGINE-INTEGRATE) the format plates of tournament and spin tables, the Short Stack and Versus You groups, the
 * two bodies of /hud/me; and (lane ENGINE-FIX) the three-position rollout, the trial spent per accepted hand the
 * viewer was dealt into on both table routes, Lightning rooms and the one answer for a game with no HUD.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockReq, mockRes } from './_testHelpers.js';

vi.mock('../http/auth.js', () => ({ authenticateRequest: vi.fn() }));
vi.mock('../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import {
  PLAYER_HUD_RATE_LIMIT_CALLERS,
  PLAYER_HUD_RATE_LIMIT_MAX,
  PLAYER_HUD_RATE_LIMIT_SWEEP,
  PLAYER_HUD_RATE_LIMIT_WINDOW_MS,
  PLAYER_HUD_UNSUPPORTED_GAME,
  createPlayerHudRateLimiter,
  handlePlayerHudMe,
  handlePlayerHudPlayer,
  handlePlayerHudTable,
  routePlayerHud,
  type PlayerHudDeps,
} from './playerHud.js';
import { PlayerHudEntitlement } from '../services/playerHud/PlayerHudEntitlement.js';
import type { PlayerHudCountRow } from '../services/playerHud/PlayerHudFormatCounters.js';
import {
  PlayerHudUsageMeter,
  type PlayerHudUsageRow,
} from '../services/playerHud/PlayerHudUsageMeter.js';
import {
  playerHudRollout,
  setPlayerHudRolloutForTest,
  type PlayerHudRollout,
} from '../services/playerHud/PlayerHudRollout.js';
import { setPlayerHudOptionForTest } from '../services/playerHud/PlayerHudOption.js';
import {
  createRuntimeSettingsStore,
  type RuntimeSettingsStore,
} from '../engine/runtimeSettings/store.js';
import { resetEngineRuntimeSettingsForTests } from '../engine/runtimeSettings/index.js';
import type { PlayerHudTableRecord } from '../services/playerHud/PlayerHudTable.js';
import {
  emptyHudProfile,
  type HudFamily,
  type OpponentHudProfile,
} from '../engine/opponentHud/OpponentHudProfile.js';

import {
  emptyObservedProfile,
  observedKey,
  type ObservedProfile,
  type ObservedIdentity,
} from '../services/playerHud/PlayerHudObserved.js';
import { playerHudFormatGroup } from '../services/playerHud/PlayerHudFormatProfile.js';
import type { PlayerHudFormat } from '../services/playerHud/PlayerHudContract.js';

const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const P2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const AWAY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const NOW = 1_800_000_000_000;

function profile(user: string, family: HudFamily, hands: number): OpponentHudProfile {
  const p = emptyHudProfile(user, family);
  p.hands = hands;
  p.recAt = NOW;
  p.life = { 'pf.vpip': [100, 30], 'pf.pfr': [100, 20], 'pf.3bet': [40, 4], 'sd.wtsd': [60, 18] };
  return p;
}

interface World {
  deps: PlayerHudDeps;
  table: PlayerHudTableRecord;
  profiles: Map<string, OpponentHudProfile>;
  pairs: Map<string, ObservedProfile>;
  warm: ReturnType<typeof vi.fn>;
  membership: { is_vip: boolean; vip_tier?: string; vip_expires_at?: string | null; role?: string };
  /** `on` false is rollout 0; `rollout` set wins over it */
  option: { on: boolean; rollout?: PlayerHudRollout };
  entitlement: PlayerHudEntitlement;
  /** the beta list rollout 1 reads (empty by default) */
  beta: Set<string>;
  betaReads: { n: number };
  betaServed: number[];
  membershipReads: { n: number };
  clock: { now: number };
  /** format rows by `family|format|user|split` (split '' when none was asked for) */
  formatRows: Map<string, PlayerHudCountRow[]>;
  /** versus rows by `viewer|opponent` */
  versusRows: Map<string, PlayerHudCountRow[]>;
  entitled: ReturnType<typeof vi.fn>;
  warmFormats: ReturnType<typeof vi.fn>;
  formatAsked: string[];
  meter: PlayerHudUsageMeter;
  saved: PlayerHudUsageRow[][];
  slept: number[];
}

const row = (id: string, n: number, hits: number, label = id): PlayerHudCountRow => ({
  id,
  label,
  n,
  hits,
});

function pairIdentity(
  format: PlayerHudFormat = 'cash',
  opponent = P1,
  family: ObservedIdentity['family'] = 'nlh',
  viewer = ME
): ObservedIdentity {
  return { viewer, opponent, family, format: playerHudFormatGroup(format) };
}

function pair(
  w: Pick<World, 'pairs'>,
  format: PlayerHudFormat = 'cash',
  opponent = P1,
  family: ObservedIdentity['family'] = 'nlh',
  viewer = ME
): ObservedProfile {
  const id = pairIdentity(format, opponent, family, viewer);
  const key = observedKey(id);
  const existing = w.pairs.get(key);
  if (existing) return existing;
  const p = emptyObservedProfile(id);
  w.pairs.set(key, p);
  return p;
}

function formatCounts(p: ObservedProfile, rows: readonly PlayerHudCountRow[], split?: '3h' | 'hu') {
  const suffix = split ? '#' + split : '';
  for (const key of Object.keys(p.c)) {
    if (key.startsWith('f:') && (split ? key.endsWith(suffix) : !key.includes('#')))
      delete p.c[key];
  }
  for (const r of rows) p.c['f:' + r.id.replace('.', '@') + suffix] = [r.n, r.hits];
}

function directCounts(p: ObservedProfile, rows: readonly PlayerHudCountRow[]) {
  for (const r of rows) p.c['v:' + r.id.slice(3)] = [r.n, r.hits];
}

function world(over: { trialAllowance?: number } = {}): World {
  const table: PlayerHudTableRecord = {
    variant: 'nlh',
    tournament: false,
    tournamentRow: null,
    seatedUserIds: [ME, P1, P2],
    handCount: 10,
  };
  const profiles = new Map<string, OpponentHudProfile>([
    [`nlh|${P1}`, profile(P1, 'nlh', 250)],
    [`nlh|${P2}`, profile(P2, 'nlh', 40)],
    [`nlh|${ME}`, profile(ME, 'nlh', 700)],
  ]);
  const pairs: World['pairs'] = new Map();
  for (const format of ['cash', 'tournament', 'spin'] as const) {
    for (const [opponent, hands] of [
      [P1, 250],
      [P2, 40],
    ] as const) {
      const p = pair({ pairs }, format, opponent);
      p.hands = hands;
      p.c =
        opponent === P1
          ? {
              's:pf.vpip': [100, 30],
              's:pf.pfr': [100, 20],
              's:pf.3bet': [40, 4],
              's:sd.wtsd': [60, 18],
            }
          : { 's:pf.vpip': [40, 12], 's:pf.pfr': [40, 8], 's:pf.3bet': [20, 2] };
    }
  }
  const warm = vi.fn();
  const membership = { is_vip: false } as World['membership'];
  const option: World['option'] = { on: true };
  const clock = { now: NOW };
  const now = () => clock.now;
  const formatRows: World['formatRows'] = new Map();
  const versusRows: World['versusRows'] = new Map();
  const entitled = vi.fn();
  const warmFormats = vi.fn();
  const formatAsked: string[] = [];
  const saved: PlayerHudUsageRow[][] = [];
  const slept: number[] = [];
  const meter = new PlayerHudUsageMeter({
    now,
    add: async (rows) => void saved.push(rows),
    trialHandsUsed: async () => 0,
  });
  const betaServed: number[] = [];
  const beta = new Set<string>();
  const betaReads = { n: 0 };
  const membershipReads = { n: 0 };
  const entitlement = new PlayerHudEntitlement({
    now,
    readMembership: async () => {
      membershipReads.n += 1;
      return membership;
    },
    trialAllowance: over.trialAllowance,
    trialPersistence: meter.trialPersistence(),
    meterUsage: (userId) => meter.add(userId, 'player_hud', 1),
  });
  const deps: PlayerHudDeps = {
    gameServer: { playerHudTable: (id) => (id === 't1' ? table : null) },
    store: {
      warm,
      profile: (u, f) => profiles.get(`${f}|${u}`) ?? null,
      familyPriors: () => ({ 'pf.vpip': [0.25, 20] }),
    },
    entitlement,
    formats: {
      observedProfile: (v, o, f, fmt) => pairs.get(observedKey(pairIdentity(fmt, o, f, v))) ?? null,
      noteEntitledViewer: entitled,
      warm: warmFormats,
      formatSeatStats: (u, f, format, size) => {
        const key = `${f}|${format}|${u}|${size ?? ''}`;
        formatAsked.push(key);
        return formatRows.get(key) ?? null;
      },
      versusStats: (viewer, opponent) => versusRows.get(`${viewer}|${opponent}`) ?? null,
    },
    sleep: async (ms) => void slept.push(ms),
    rollout: () => option.rollout ?? (option.on ? 2 : 0),
    betaList: {
      has: async (u) => {
        betaReads.n += 1;
        return beta.has(u);
      },
    },
    noteBetaServed: (at) => void betaServed.push(at),
    rateLimit: createPlayerHudRateLimiter(now),
    now,
  };
  return {
    deps,
    table,
    profiles,
    pairs,
    warm,
    membership,
    option,
    entitlement,
    beta,
    betaReads,
    betaServed,
    membershipReads,
    clock,
    formatRows,
    versusRows,
    entitled,
    warmFormats,
    formatAsked,
    meter,
    saved,
    slept,
  };
}

type Handler = typeof handlePlayerHudTable;
async function call(
  handler: Handler,
  deps: PlayerHudDeps,
  body: unknown,
  user: string | null = ME
) {
  vi.mocked(authenticateRequest).mockResolvedValue(user ? { userId: user } : null);
  vi.mocked(readBody).mockResolvedValue(typeof body === 'string' ? body : JSON.stringify(body));
  const { res, captured } = mockRes();
  await handler(mockReq(), res, deps);
  return { status: captured.statusCode, json: JSON.parse(captured.body ?? 'null') };
}

/** An accepted hand: the recorder tells the entitlement who was dealt in (handlers/playerHud.ts wires this). */
let handSeq = 0;
const dealt = (w: World, users: readonly string[] = [ME, P1, P2]): number =>
  w.entitlement.onAcceptedHand(`hand-${++handSeq}`, users);

beforeEach(() => {
  vi.mocked(authenticateRequest).mockReset();
  vi.mocked(readBody).mockReset();
  setPlayerHudOptionForTest(null);
  delete process.env.PLAYER_VIP_HUD;
});

describe('POST /hud/table', () => {
  it('option off: 404 with the body of a route that does not exist, before the session is even read', async () => {
    const w = world();
    w.option.on = false;
    for (const handler of [handlePlayerHudTable, handlePlayerHudPlayer, handlePlayerHudMe]) {
      const r = await call(handler, w.deps, { tableId: 't1', userId: P1 });
      expect(r).toEqual({ status: 404, json: { error: 'Not Found' } });
    }
    expect(authenticateRequest).not.toHaveBeenCalled();
    expect(w.warm).not.toHaveBeenCalled();
  });

  it('no session: 401', async () => {
    const r = await call(handlePlayerHudTable, world().deps, { tableId: 't1' }, null);
    expect(r.status).toBe(401);
  });

  it('a bad body or no table id: 400; a table this engine does not hold: 404', async () => {
    const w = world();
    expect((await call(handlePlayerHudTable, w.deps, '{not json')).status).toBe(400);
    expect((await call(handlePlayerHudTable, w.deps, '[1]')).status).toBe(400);
    expect((await call(handlePlayerHudTable, w.deps, {})).status).toBe(400);
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 'nope' })).status).toBe(404);
  });

  it('a caller who is not seated at the table gets 403 and nothing else, VIP or not', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.membership.vip_tier = 'lifetime';
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' }, AWAY);
    expect(r).toEqual({
      status: 403,
      json: { success: false, error: 'Only Seated Players Can See This' },
    });
    expect(
      (await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 }, AWAY)).status
    ).toBe(403);
  });

  it('vip: every other seat, never the viewer, with the exact plate', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.membership.vip_tier = 'lifetime';
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      v: 1,
      tableId: 't1',
      family: 'nlh',
      format: 'cash',
      access: 'vip',
    });
    expect('trialHandsLeft' in r.json).toBe(false);
    expect(Object.keys(r.json.seats).sort()).toEqual([P1, P2]);
    expect(r.json).toMatchObject({ viewerId: ME, opponentSampleScope: 'shared_dealt_hands' });
    expect(r.json.seats[P1].hands).toBe(250);
    expect(r.json.seats[P1].confidence).toBe(2);
    expect(r.json.seats[P2].confidence).toBe(1);
    // All three rates use this viewer's observed opportunities.
    expect(r.json.seats[P1].plate.map((s: { id: string; pct: number }) => [s.id, s.pct])).toEqual([
      ['vpip', 30],
      ['pfr', 20],
      ['threeBet', 10],
      ['af', null],
    ]);
    expect(w.warm).not.toHaveBeenCalled();
  });

  it('sends exactly ten shared hands despite a 4,000-hand opponent and a much larger sample for another viewer', async () => {
    const w = world();
    w.membership.is_vip = true;
    const ten = pair(w);
    ten.hands = 10;
    ten.c = { 's:pf.vpip': [10, 9] };
    w.profiles.set(`nlh|${P1}`, profile(P1, 'nlh', 4000));
    pair(w, 'cash', P1, 'nlh', P2).hands = 750;
    const ownProfile = vi.spyOn(w.deps.store, 'profile');
    const priors = vi.spyOn(w.deps.store, 'familyPriors');
    const body = { tableId: 't1', userId: P1, viewerId: P2 };
    const plates = await call(handlePlayerHudTable, w.deps, body);
    const detail = await call(handlePlayerHudPlayer, w.deps, body);
    for (const packet of [plates, detail]) {
      expect(packet.status).toBe(200);
      expect(packet.json).toMatchObject({
        viewerId: ME,
        opponentSampleScope: 'shared_dealt_hands',
      });
    }
    expect(plates.json.seats[P1]).toMatchObject({ hands: 10, confidence: 1 });
    expect(plates.json.seats[P1].plate[0]).toMatchObject({ id: 'vpip', pct: null, n: 10 });
    expect(detail.json).toMatchObject({ hands: 10, confidence: 1 });
    expect(detail.json.groups[0].stats[0]).toMatchObject({ id: 'vpip', pct: null, n: 10 });
    expect(detail.json.groups[0].stats[0]).not.toHaveProperty('mid');
    expect(ownProfile).not.toHaveBeenCalled();
    expect(priors).not.toHaveBeenCalled();
  });

  it('locked: access locked and an EMPTY seats map; nothing is warmed or built', async () => {
    const w = world({ trialAllowance: 0 });
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      v: 1,
      tableId: 't1',
      family: 'nlh',
      format: 'cash',
      access: 'locked',
      seats: {},
    });
    expect(w.warm).not.toHaveBeenCalled();
    // a locked viewer is not noted as entitled, nothing is asked of the format store, nothing is metered
    expect(w.entitled).not.toHaveBeenCalled();
    expect(w.warmFormats).not.toHaveBeenCalled();
    expect(w.formatAsked).toEqual([]);
    expect(w.meter.stats().noted).toBe(0);
  });

  it('trial: one hand is spent for each accepted hand he was dealt into while served, then locks', async () => {
    const w = world({ trialAllowance: 3 });
    const left = async () => {
      const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
      return [r.json.access, r.json.trialHandsLeft, Object.keys(r.json.seats).length];
    };
    // a request spends nothing, however often it is made
    expect(await left()).toEqual(['trial', 3, 2]);
    expect(await left()).toEqual(['trial', 3, 2]);
    // the hand ends: he was dealt in and the HUD was being served to him
    expect(dealt(w)).toBe(1);
    w.table.handCount = 11;
    expect(await left()).toEqual(['trial', 2, 2]);
    // a hand he was NOT dealt into spends nothing
    expect(dealt(w, [P1, P2])).toBe(0);
    expect(await left()).toEqual(['trial', 2, 2]);
    dealt(w);
    w.table.handCount = 12;
    expect(await left()).toEqual(['trial', 1, 2]);
    dealt(w);
    w.table.handCount = 13;
    expect(await left()).toEqual(['locked', undefined, 0]);
    // locked: further hands spend nothing
    expect(dealt(w)).toBe(0);
    expect(w.entitlement.trialHandsUsed(ME)).toBe(3);
    // becoming a member lifts the lock once the cached verdict is a minute old
    w.membership.is_vip = true;
    w.membership.vip_tier = 'lifetime';
    w.clock.now += 61_000;
    expect(await left()).toEqual(['vip', undefined, 2]);
  });

  it('REVIEW H1: the popup route alone spends the trial too, and a kept answer spends as much as asking every hand', async () => {
    const w = world({ trialAllowance: 2 });
    // only ever the popup, once
    const first = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(first.json.access).toBe('trial');
    expect(first.json.groups.length).toBeGreaterThan(0);
    // two hands he is dealt into, with no further request at all
    expect(dealt(w)).toBe(1);
    expect(dealt(w)).toBe(1);
    expect(w.entitlement.trialHandsUsed(ME)).toBe(2);
    w.table.handCount = 12;
    const after = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(after.json).toMatchObject({ access: 'locked', groups: [], hands: 0 });
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).json.access).toBe(
      'locked'
    );
  });

  it('REVIEW L2: the hand that spends the last trial hand never flips to locked on a repeat request', async () => {
    const w = world({ trialAllowance: 1 });
    w.deps.gameServer = {
      playerHudTable: (id) =>
        id === 't1' ? w.table : id === 't2' ? { ...w.table, handCount: 500 } : null,
    };
    // served at two tables, both hands in progress
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).json.trialHandsLeft).toBe(
      1
    );
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't2' })).json.trialHandsLeft).toBe(
      1
    );
    // the hand at t2 ends and spends the last one while the hand at t1 is still being played
    expect(dealt(w)).toBe(1);
    for (let i = 0; i < 3; i++) {
      const again = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
      expect(again.json).toMatchObject({ access: 'trial', trialHandsLeft: 0 });
      expect(Object.keys(again.json.seats)).toHaveLength(2);
      const popup = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
      expect(popup.json.access).toBe('trial');
    }
    // nothing more is spent by those repeats or by the hand they belong to ending
    expect(dealt(w)).toBe(0);
    expect(w.entitlement.trialHandsUsed(ME)).toBe(1);
    // the next hand of that table is locked
    w.table.handCount = 11;
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).json).toMatchObject({
      access: 'locked',
      seats: {},
    });
  });

  it('REVIEW L3: one hand is one trial hand however many tables he plays (no per-table memory to overflow)', async () => {
    const w = world({ trialAllowance: 50 });
    const tables = Array.from({ length: 12 }, (_, i) => `t${i + 1}`);
    w.deps.gameServer = {
      playerHudTable: (id) => (tables.includes(id) ? { ...w.table, handCount: 7 } : null),
    };
    // twelve tables, two rounds of requests each
    for (let round = 0; round < 2; round++)
      for (const tableId of tables) await call(handlePlayerHudTable, w.deps, { tableId });
    expect(w.entitlement.trialHandsUsed(ME)).toBe(0);
    // twelve hands end, one per table: twelve trial hands, and the same hand reported twice is one
    for (let i = 0; i < 12; i++) {
      const id = `multi-${i}`;
      expect(w.entitlement.onAcceptedHand(id, [ME, P1])).toBe(1);
      expect(w.entitlement.onAcceptedHand(id, [ME, P1])).toBe(0);
    }
    expect(w.entitlement.trialHandsUsed(ME)).toBe(12);
  });

  it('a viewer who stops asking stops being charged: served for ten minutes after his last packet', async () => {
    const w = world({ trialAllowance: 10 });
    await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    w.clock.now += 9 * 60_000;
    expect(dealt(w)).toBe(1);
    w.clock.now += 2 * 60_000;
    expect(dealt(w)).toBe(0);
  });

  it('a trial hand is not spent when no seat could be served', async () => {
    const w = world({ trialAllowance: 3 });
    w.pairs.clear();
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(r.json).toMatchObject({ access: 'trial', trialHandsLeft: 3, seats: {} });
    // nothing was served, so the hands he is dealt spend nothing; nor does the popup with no groups
    await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(dealt(w)).toBe(0);
    expect(w.entitlement.trialHandsUsed(ME)).toBe(0);
  });

  it('a seat with no ready profile is left out and warmed; never an error', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.pairs.delete(observedKey(pairIdentity('cash', P2)));
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(r.status).toBe(200);
    expect(Object.keys(r.json.seats)).toEqual([P1]);
    expect(w.warm).not.toHaveBeenCalled();
    expect(w.warmFormats).toHaveBeenCalledWith([ME, P1, P2], 'nlh', 'cash', [ME]);
  });

  it('a profile of zero hands is served with confidence 0', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.pairs.set(
      observedKey(pairIdentity('cash', P2)),
      emptyObservedProfile(pairIdentity('cash', P2))
    );
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(r.json.seats[P2]).toMatchObject({ hands: 0, confidence: 0 });
    expect(r.json.seats[P2].plate[0]).toMatchObject({ id: 'vpip', pct: null, n: 0, tone: null });
  });

  it('a game the engine does not deal: one refusal on all three routes, never an empty "vip" packet', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.table.variant = 'razz';
    const refusal = { status: 404, json: { success: false, error: PLAYER_HUD_UNSUPPORTED_GAME } };
    expect(PLAYER_HUD_UNSUPPORTED_GAME).toBe('This Game Has No HUD Yet');
    expect(await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).toEqual(refusal);
    expect(await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 })).toEqual(
      refusal
    );
    expect(await call(handlePlayerHudMe, w.deps, { tableId: 't1' })).toEqual(refusal);
    expect(w.warm).not.toHaveBeenCalled();
    expect(w.entitled).not.toHaveBeenCalled();
    // an observer of that table learns nothing about its game: still the 403
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' }, AWAY)).status).toBe(403);
  });

  it('a Lightning room: the hand it is shown is the table, and its hand id tells one hand from the next', async () => {
    const w = world({ trialAllowance: 1 });
    const room = { ...w.table, handCount: 0, handId: 'lightning-hand-1', seatedUserIds: [ME, P1] };
    w.deps.gameServer = { playerHudTable: (id) => (id === 'pool-1' ? room : null) };
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 'pool-1' });
    expect(r.json).toMatchObject({ tableId: 'pool-1', access: 'trial', trialHandsLeft: 1 });
    expect(Object.keys(r.json.seats)).toEqual([P1]);
    // that hand ends and spends his one trial hand; a repeat for the SAME hand still stands
    expect(dealt(w, [ME, P1])).toBe(1);
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 'pool-1' })).json.access).toBe(
      'trial'
    );
    // the room is dealt its next hand: a new id, and he is locked
    room.handId = 'lightning-hand-2';
    room.seatedUserIds = [ME, P2];
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 'pool-1' })).json).toMatchObject({
      access: 'locked',
      seats: {},
    });
  });

  it('the format comes from the tournament record the engine holds', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.table.variant = 'plo5';
    for (const fmt of ['tournament', 'spin'] as const) pair(w, fmt, P1, 'plo5').hands = 600;
    const format = async (row: Record<string, unknown> | null) => {
      w.table.tournament = true;
      w.table.tournamentRow = row;
      const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
      return [r.json.format, r.json.seats[P1].plate.map((s: { id: string }) => s.id).join()];
    };
    // every tournament format prints the open-shove rate fourth (cash keeps the lifetime four: next describe)
    const omaha = 'vpip,pfr,threeBet,shove';
    expect(await format({ format_contract: 'mtt-v2', variant: 'freezeout' })).toEqual([
      'tournament',
      omaha,
    ]);
    expect(await format({ format_contract: 'sng-v1' })).toEqual(['sng', omaha]);
    expect(await format({ format_contract: 'spin-v1' })).toEqual(['spin', omaha]);
    expect(await format({ format_contract: 'mtt-v2', tournament_type: 'SATELLITE' })).toEqual([
      'satellite',
      omaha,
    ]);
    expect(await format(null)).toEqual(['tournament', omaha]);
  });

  it('rate limit: 60 requests a minute per caller across the routes, then 429; another caller is unaffected', async () => {
    const w = world();
    w.membership.is_vip = true;
    expect([PLAYER_HUD_RATE_LIMIT_MAX, PLAYER_HUD_RATE_LIMIT_WINDOW_MS]).toEqual([60, 60_000]);
    for (let i = 0; i < 59; i++)
      expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).status).toBe(200);
    expect((await call(handlePlayerHudMe, w.deps, {})).status).toBe(200);
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).status).toBe(429);
    expect((await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 })).status).toBe(
      429
    );
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' }, P1)).status).toBe(200);
    w.clock.now += 60_000;
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).status).toBe(200);
  });

  it('REVIEW L4: the limiter lets go of finished windows a few at a time, never by walking every caller', () => {
    expect([PLAYER_HUD_RATE_LIMIT_CALLERS, PLAYER_HUD_RATE_LIMIT_SWEEP]).toEqual([5_000, 16]);
    let at = 0;
    const limit = createPlayerHudRateLimiter(() => at, 60, 60_000, 100);
    for (let i = 0; i < 100; i++) expect(limit(`old-${i}`)).toBe(true);
    expect(limit.size()).toBe(100);
    // their windows are still running: a new caller forgets none of them
    at = 30_000;
    limit('fresh-0');
    expect(limit.size()).toBe(101);
    // their windows are over: each new caller lets go of at most 16
    at = 61_000;
    limit('fresh-1');
    expect(limit.size()).toBe(102 - PLAYER_HUD_RATE_LIMIT_SWEEP);
    for (let i = 2; i < 12; i++) limit(`fresh-${i}`);
    // every finished window is gone; the two callers whose windows run on are kept and still counted
    expect(limit.size()).toBeLessThanOrEqual(100);
    for (let i = 0; i < 59; i++) expect(limit('fresh-1')).toBe(true);
    expect(limit('fresh-1')).toBe(false);
  });

  it('a fault inside the read path is a 500 with a plain message, never a thrown request', async () => {
    const w = world();
    w.deps.formats.observedProfile = () => {
      throw new Error('boom');
    };
    w.membership.is_vip = true;
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(r).toEqual({
      status: 500,
      json: { success: false, error: 'The HUD Is Unavailable Right Now' },
    });
  });
});

describe('POST /hud/table: format plates, the entitled viewer and metering (lane ENGINE-INTEGRATE)', () => {
  const vip = (w: World) => {
    w.membership.is_vip = true;
    w.membership.vip_tier = 'lifetime';
  };
  const tournament = (w: World, contract: string) => {
    w.table.tournament = true;
    w.table.tournamentRow = { format_contract: contract };
  };
  type Stat = {
    id: string;
    pct: number | null;
    n: number;
    tone: string | null;
    mid?: number | null;
  };
  const plate = (seat: { plate: Stat[] }) =>
    seat.plate.map((s) => [s.id, s.pct, s.n, s.tone, s.mid ?? null]);

  it('a cash plate uses the shared hand counters and excludes population comparisons', async () => {
    const w = world();
    vip(w);
    w.formatRows.set(`nlh|cash|${P1}|`, [row('vpip', 500, 400)]);
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(plate(r.json.seats[P1])).toEqual([
      ['vpip', 30, 100, null, null],
      ['pfr', 20, 100, null, null],
      ['threeBet', 10, 40, null, null],
      ['af', null, 0, null, null],
    ]);
    expect(w.formatAsked).toEqual([]);
    // the viewer is noted as entitled and the table's profiles are asked for: everyone seated, him as the viewer
    expect(w.entitled).toHaveBeenCalledWith(ME);
    expect(w.warmFormats).toHaveBeenCalledWith([ME, P1, P2], 'nlh', 'cash', [ME]);
  });

  it('a tournament plate uses only shared evidence for its format adjustments and open-shove rate', async () => {
    const w = world();
    vip(w);
    tournament(w, 'mtt-v2');
    formatCounts(pair(w, 'tournament'), [
      row('vpip', 200, 50),
      row('pfr', 0, 0),
      row('threeBet', 50, 10),
      row('foldTo3Bet', 0, 0),
      row('openShove', 40, 10),
      row('openShove.b10', 12, 9),
    ]);
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(r.json.format).toBe('tournament');
    expect(plate(r.json.seats[P1])).toEqual([
      // With the pair's base rate of 30%, (50 + 20 × 0.30) / 220 = 25.5%.
      ['vpip', 25.5, 200, null, null],
      // No format opportunity, so the base rate from the same pair stands.
      ['pfr', 20, 100, null, null],
      // The pair has four three-bets in 40 base opportunities.
      ['threeBet', 17.1, 50, null, null],
      // the open-shove total, raw: 10 / 40
      ['shove', 25, 40, null, null],
    ]);
    expect(r.json.seats[P1].plate[3].label).toBe('Shove');
    expect(r.json.seats[P1].plate.every((s: { trend: unknown }) => s.trend === null)).toBe(true);
    // Confidence is based on the number of shared hands.
    expect(r.json.seats[P1]).toMatchObject({ hands: 250, confidence: 2 });
    // This pair has base evidence but no short-stack opportunities.
    expect(plate(r.json.seats[P2])).toEqual([
      ['vpip', 30, 40, null, null],
      ['pfr', 20, 40, null, null],
      ['threeBet', 10, 20, null, null],
      ['shove', null, 0, null, null],
    ]);
    expect(w.warmFormats).toHaveBeenCalledWith([ME, P1, P2], 'nlh', 'tournament', [ME]);
    expect(w.formatAsked).toEqual([]);
  });

  it('sit and go and satellite tables read the same format group under their own format name', async () => {
    for (const [contract, format] of [
      ['sng-v1', 'sng'],
      ['seat-first-satellite-v1', 'satellite'],
    ] as const) {
      const w = world();
      vip(w);
      tournament(w, contract);
      formatCounts(pair(w, format), [row('openShove', 40, 16)]);
      const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
      expect(r.json.format).toBe(format);
      expect(plate(r.json.seats[P1])[3]).toEqual(['shove', 40, 40, null, null]);
    }
  });

  it('a spin plate reads the split that matches the players at the table: three-handed, then heads-up', async () => {
    const w = world();
    vip(w);
    tournament(w, 'spin-v1');
    formatCounts(pair(w, 'spin'), [row('vpip', 100, 40), row('openShove', 20, 5)], '3h');
    formatCounts(pair(w, 'spin'), [row('vpip', 60, 45), row('openShove', 30, 18)], 'hu');
    const three = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(three.json.format).toBe('spin');
    // Three-handed observed VPIP blends with the same pair's 30% base rate.
    expect(plate(three.json.seats[P1])[0]).toEqual(['vpip', 38.3, 100, null, null]);
    expect(plate(three.json.seats[P1])[3]).toEqual(['shove', 25, 20, null, null]);
    w.table.seatedUserIds = [ME, P1];
    w.table.handCount = 11;
    const two = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    // Sixty of the pair's hundred opportunities were heads-up.
    expect(plate(two.json.seats[P1])[0]).toEqual(['vpip', 63.8, 100, null, null]);
    expect(plate(two.json.seats[P1])[3]).toEqual(['shove', 60, 30, null, null]);
    expect(w.formatAsked).toEqual([]);
  });

  it('usage and the trial are metered per accepted hand dealt while served, for vip and trial, and written only by a flush', async () => {
    const w = world({ trialAllowance: 5 });
    await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    // the caller's own profile is free and marks nothing
    await call(handlePlayerHudMe, w.deps, { tableId: 't1' });
    dealt(w);
    dealt(w);
    expect(w.saved).toEqual([]);
    expect(await w.meter.flush()).toBe(true);
    const month = new Date(NOW).toISOString().slice(0, 7);
    expect(w.saved).toHaveLength(1);
    // the trial rows go first
    expect(w.saved[0]).toEqual([
      { user_id: ME, feature: 'player_hud_trial_hands', month, amount: 2 },
      { user_id: ME, feature: 'player_hud', month, amount: 2 },
    ]);
    // a vip is metered under player_hud only
    w.membership.is_vip = true;
    w.membership.vip_tier = 'lifetime';
    w.clock.now += 61_000;
    w.table.handCount = 12;
    await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    dealt(w);
    await w.meter.flush();
    expect(w.saved[1]).toEqual([{ user_id: ME, feature: 'player_hud', month, amount: 1 }]);
  });

  it('/hud/me alone never marks a viewer as served: his own numbers cost nothing', async () => {
    const w = world({ trialAllowance: 5 });
    for (let i = 0; i < 3; i++) await call(handlePlayerHudMe, w.deps, { tableId: 't1' });
    expect(dealt(w)).toBe(0);
    expect(w.meter.stats().noted).toBe(0);
  });

  it('no seat served: nothing is metered', async () => {
    const w = world();
    vip(w);
    w.pairs.clear();
    await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    dealt(w);
    expect(w.meter.stats().noted).toBe(0);
  });
});

describe('POST /hud/player', () => {
  it('vip: the popup of another seated player', async () => {
    const w = world();
    w.membership.is_vip = true;
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      v: 1,
      userId: P1,
      viewerId: ME,
      opponentSampleScope: 'shared_dealt_hands',
      family: 'nlh',
      format: 'cash',
      access: 'vip',
      hands: 250,
      confidence: 2,
    });
    expect(r.json.groups.map((g: { id: string }) => g.id)).toEqual([
      'preflop',
      'postflop',
      'showdown',
    ]);
    expect(r.json.groups[0].stats[0]).toEqual({
      id: 'vpip',
      label: 'VPIP',
      pct: 30,
      n: 100,
      tone: null,
      trend: null,
    });
  });

  it('locked: no groups and no hands', async () => {
    const w = world({ trialAllowance: 0 });
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(r.json).toEqual({
      v: 1,
      userId: P1,
      family: 'nlh',
      format: 'cash',
      access: 'locked',
      hands: 0,
      confidence: 0,
      groups: [],
    });
  });

  it('trial: served, and a request by itself spends nothing', async () => {
    const w = world({ trialAllowance: 2 });
    for (let i = 0; i < 4; i++) {
      const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
      expect(r.json.access).toBe('trial');
      expect(r.json.groups.length).toBeGreaterThan(0);
    }
    expect(w.entitlement.trialHandsUsed(ME)).toBe(0);
  });

  it('refuses a player who is not at the table, and the caller himself', async () => {
    const w = world();
    w.membership.is_vip = true;
    expect(
      (await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: AWAY })).status
    ).toBe(404);
    expect((await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: ME })).status).toBe(
      404
    );
    expect((await call(handlePlayerHudPlayer, w.deps, { tableId: 't1' })).status).toBe(400);
  });

  it('a player with no ready profile: confidence 0, no groups, warmed', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.pairs.delete(observedKey(pairIdentity()));
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ hands: 0, confidence: 0, groups: [] });
    expect(w.warm).not.toHaveBeenCalled();
    expect(w.warmFormats).toHaveBeenCalledWith([ME, P1, P2], 'nlh', 'cash', [ME]);
  });
});

describe('POST /hud/player: Short Stack and Versus You (lane ENGINE-INTEGRATE)', () => {
  type Group = {
    id: string;
    label: string;
    stats: {
      id: string;
      label: string;
      pct: number | null;
      n: number;
      tone: string | null;
      mid?: number | null;
    }[];
  };
  const group = (json: { groups: Group[] }, id: string) => json.groups.find((g) => g.id === id);
  const short = () => [
    row('vpip', 300, 90, 'VPIP'),
    row('pfr', 300, 60, 'PFR'),
    row('threeBet', 0, 0, '3-Bet'),
    row('foldTo3Bet', 20, 12, 'Fold To 3-Bet'),
    row('openShove', 50, 20, 'Open Shove'),
    row('openShove.b10', 20, 15, 'Open Shove Under 10 BB'),
    row('openShove.b15', 0, 0, 'Open Shove 10-15 BB'),
    row('openShove.b40p', 30, 5, 'Open Shove 40+ BB'),
    row('callShove', 10, 3, 'Call Shove'),
    row('callShove.b25', 10, 3, 'Call Shove 15-25 BB'),
    row('restealShove', 0, 0, 'Resteal Shove'),
    row('foldBbToRaise', 40, 30, 'Fold BB To Raise'),
  ];
  const versus = (hands: number) => [
    row('vs.hands', hands, Math.min(hands, 12), 'Hands Together'),
    row('vs.threeBet', 10, 4, '3-Bet Your Open'),
    row('vs.foldTo3Bet', 0, 0, 'Fold To Your 3-Bet'),
    row('vs.cbet', 8, 6, 'C-Bet Into You'),
    row('vs.foldToCbet', 5, 1, 'Fold To Your C-Bet'),
    row('vs.showdownWon', 6, 4, 'Showdowns Won Vs You'),
    row('vs.showdownLost', 6, 2, 'Showdowns Lost Vs You'),
  ];
  const tournamentWorld = (over: { trialAllowance?: number } = {}) => {
    const w = world(over);
    w.table.tournament = true;
    w.table.tournamentRow = { format_contract: 'mtt-v2' };
    formatCounts(pair(w, 'tournament'), short());
    pair(w, 'tournament').hands = 350;
    return w;
  };

  it('a tournament popup: format numbers in Preflop, then Short Stack with each total and only the bands he has met', async () => {
    const w = tournamentWorld();
    w.membership.is_vip = true;
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(r.json.format).toBe('tournament');
    expect(r.json.groups.map((g: Group) => g.id).slice(0, 2)).toEqual(['preflop', 'shortStack']);
    const pre = group(r.json, 'preflop')!;
    const byId = new Map(pre.stats.map((s) => [s.id, s]));
    // The pair's 300 VPIP opportunities are shown as 200+; the rate uses all 300.
    expect(byId.get('vpip')).toMatchObject({ pct: 30, n: 200, label: 'VPIP' });
    // The pair's PFR is 20% in both sources.
    expect(byId.get('pfr')).toMatchObject({ pct: 20, n: 200, tone: null });
    expect(byId.get('threeBet')).toMatchObject({ pct: 10, n: 40 });
    // With no base opportunity, the pair's twenty format opportunities supply the raw rate.
    expect(byId.get('foldTo3Bet')).toMatchObject({ pct: 60, n: 20, label: 'Fold To 3-Bet' });
    expect(group(r.json, 'shortStack')).toEqual({
      id: 'shortStack',
      label: 'Short Stack',
      stats: [
        { id: 'shove', label: 'Open Shove', pct: 40, n: 50, tone: null, trend: null },
        {
          id: 'shoveUnder10',
          label: 'Open Shove Under 10 BB',
          pct: 75,
          n: 20,
          tone: null,
          trend: null,
        },
        {
          id: 'shove40Plus',
          label: 'Open Shove 40+ BB',
          pct: 16.7,
          n: 30,
          tone: null,
          trend: null,
        },
        // ten opportunities: under the floor of 20, so no rate is printed and the sample still is (review L1)
        {
          id: 'callShove',
          label: 'Call Shove',
          pct: null,
          n: 10,
          tone: null,
          trend: null,
        },
        {
          id: 'callShove15To25',
          label: 'Call Shove 15-25 BB',
          pct: null,
          n: 10,
          tone: null,
          trend: null,
        },
        // a total with no opportunity yet is shown as unknown, never as zero percent
        {
          id: 'restealShove',
          label: 'Resteal Shove',
          pct: null,
          n: 0,
          tone: null,
          trend: null,
        },
        {
          id: 'foldBbToRaise',
          label: 'Fold BB To Raise',
          pct: 75,
          n: 40,
          tone: null,
          trend: null,
        },
      ],
    });
    expect(group(r.json, 'versusYou')).toBeUndefined();
    expect(w.entitled).toHaveBeenCalledWith(ME);
    expect(w.warmFormats).toHaveBeenCalledWith([ME, P1, P2], 'nlh', 'tournament', [ME]);
  });

  it('Short Stack is left out on a cash table, and when he has had no short-stack opportunity', async () => {
    const cash = world();
    cash.membership.is_vip = true;
    formatCounts(pair(cash, 'cash'), [row('openShove', 9, 9)]);
    const c = await call(handlePlayerHudPlayer, cash.deps, { tableId: 't1', userId: P1 });
    expect(group(c.json, 'shortStack')).toBeUndefined();
    expect(cash.formatAsked).toEqual([]);
    const w = tournamentWorld();
    w.membership.is_vip = true;
    formatCounts(pair(w, 'tournament'), [row('vpip', 5, 1), row('openShove', 0, 0)]);
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(group(r.json, 'shortStack')).toBeUndefined();
  });

  it('a spin popup reads the split of the table', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.table.tournament = true;
    w.table.tournamentRow = { format_contract: 'spin-v1' };
    w.table.seatedUserIds = [ME, P1];
    formatCounts(pair(w, 'spin'), [row('openShove', 28, 21, 'Open Shove')], 'hu');
    formatCounts(pair(w, 'spin'), [row('openShove', 80, 8, 'Open Shove')], '3h');
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(group(r.json, 'shortStack')!.stats[0]).toMatchObject({ id: 'shove', pct: 75, n: 28 });
  });

  it('Versus You uses shared opportunities for both VIP and trial viewers, even when a population prior exists', async () => {
    for (const access of ['vip', 'trial'] as const) {
      const w = world({ trialAllowance: 5 });
      if (access === 'vip') w.membership.is_vip = true;
      w.deps.store.familyPriors = () => ({ 'pf.vpip': [0.25, 20], 'pf.3bet': [0.1, 10] });
      directCounts(pair(w), versus(42));
      const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
      expect(r.json.access).toBe(access);
      expect(r.json.groups.at(-1)).toEqual({
        id: 'versusYou',
        label: 'Versus You',
        stats: [
          // a count, not a rate
          {
            id: 'vsHands',
            label: 'Hands Together',
            pct: null,
            n: 42,
            tone: null,
            trend: null,
          },
          // Ten observed three-bet opportunities cannot produce a displayed rate.
          {
            id: 'vsThreeBet',
            label: '3-Bet Your Open',
            pct: null,
            n: 10,
            tone: null,
            trend: null,
          },
          // no population prior and fewer than 20 opportunities: the sample, and no rate (never "100%" from one)
          {
            id: 'vsCbet',
            label: 'C-Bet Into You',
            pct: null,
            n: 8,
            tone: null,
            trend: null,
          },
          {
            id: 'vsFoldToCbet',
            label: 'Fold To Your C-Bet',
            pct: null,
            n: 5,
            tone: null,
            trend: null,
          },
          {
            id: 'vsShowdownWon',
            label: 'Showdowns Won Vs You',
            pct: null,
            n: 6,
            tone: null,
            trend: null,
          },
          {
            id: 'vsShowdownLost',
            label: 'Showdowns Lost Vs You',
            pct: null,
            n: 6,
            tone: null,
            trend: null,
          },
        ],
      });
    }
  });

  it('Versus You is left out with no hands together, when the pair is not loaded, and for the other pair', async () => {
    const w = world();
    w.membership.is_vip = true;
    directCounts(pair(w), versus(0));
    // the rows of ANOTHER viewer against P2 are never this viewer's
    directCounts(pair(w, 'cash', P2, 'nlh', P1), versus(30));
    for (const userId of [P1, P2]) {
      const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId });
      expect(r.json.groups.length).toBeGreaterThan(0);
      expect(group(r.json, 'versusYou')).toBeUndefined();
    }
  });

  it('a locked viewer: no groups, no Versus You, not noted as entitled, nothing asked of the format store', async () => {
    const w = tournamentWorld({ trialAllowance: 0 });
    directCounts(pair(w), versus(42));
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(r.json).toMatchObject({ access: 'locked', groups: [], hands: 0 });
    expect(w.entitled).not.toHaveBeenCalled();
    expect(w.warmFormats).not.toHaveBeenCalled();
    expect(w.formatAsked).toEqual([]);
  });
});

describe('POST /hud/me', () => {
  it('is free: a locked viewer still gets his own groups, with his real access beside them', async () => {
    const w = world({ trialAllowance: 0 });
    const r = await call(handlePlayerHudMe, w.deps, { tableId: 't1' });
    expect(r.status).toBe(200);
    // his own true count: /hud/me is not banded (contract rule 6 bands opponents only)
    expect(r.json).toMatchObject({ userId: ME, access: 'locked', hands: 700, confidence: 3 });
    expect(r.json.groups.length).toBeGreaterThan(0);
  });

  it("with no table: the family named in the body, Hold'em by default, as cash", async () => {
    const w = world();
    w.profiles.set(`plo4|${ME}`, profile(ME, 'plo4', 20));
    expect((await call(handlePlayerHudMe, w.deps, { family: 'plo4' })).json).toMatchObject({
      family: 'plo4',
      format: 'cash',
      hands: 20,
    });
    expect((await call(handlePlayerHudMe, w.deps, {})).json).toMatchObject({
      family: 'nlh',
      hands: 700,
    });
    expect((await call(handlePlayerHudMe, w.deps, { family: 'nonsense' })).json.family).toBe('nlh');
    // a table he is not seated at does not lend its game
    expect((await call(handlePlayerHudMe, w.deps, { tableId: 't1' }, AWAY)).json).toMatchObject({
      userId: AWAY,
      family: 'nlh',
      hands: 0,
      groups: [],
    });
  });

  it('body { format, family? }: the named format of the named family, with the format profile and Short Stack', async () => {
    const w = world({ trialAllowance: 0 });
    w.profiles.set(`plo4|${ME}`, profile(ME, 'plo4', 20));
    w.formatRows.set(`nlh|tournament|${ME}|`, [
      row('vpip', 400, 100, 'VPIP'),
      row('openShove', 30, 12, 'Open Shove'),
    ]);
    const r = await call(handlePlayerHudMe, w.deps, { format: 'tournament' });
    expect(r.status).toBe(200);
    // the caller's real access, with his groups in full all the same
    expect(r.json).toMatchObject({
      userId: ME,
      family: 'nlh',
      format: 'tournament',
      access: 'locked',
      hands: 700,
      confidence: 3,
    });
    const ids = r.json.groups.map((g: { id: string }) => g.id);
    expect(ids.slice(0, 2)).toEqual(['preflop', 'shortStack']);
    expect(ids).not.toContain('versusYou');
    // toward his own lifetime 0.2917: (100 + 5.83) / 420 = 25.2
    expect(r.json.groups[0].stats[0]).toMatchObject({ id: 'vpip', pct: 25.2, n: 400, mid: 25 });
    expect(r.json.groups[1].stats[0]).toMatchObject({ id: 'shove', pct: 40, n: 30 });
    // his own format profile is asked for; he is not noted as a viewer by asking about himself
    expect(w.warmFormats).toHaveBeenCalledWith([ME], 'nlh', 'tournament', []);
    expect(w.entitled).not.toHaveBeenCalled();
    expect(w.slept).toEqual([]);

    for (const format of ['cash', 'tournament', 'sng', 'spin', 'satellite']) {
      const each = await call(handlePlayerHudMe, w.deps, { format, family: 'plo4' });
      expect(each.status).toBe(200);
      expect(each.json).toMatchObject({ family: 'plo4', format, hands: 20, access: 'locked' });
    }
    // cash asks nothing of the format store
    expect(w.formatAsked.filter((k) => k.includes('|cash|'))).toEqual([]);
  });

  it('a format that is not one of the five is a 400; a table he is seated at decides over the body', async () => {
    const w = world();
    for (const format of ['mtt', 'CASH', 7, {}, ''])
      expect((await call(handlePlayerHudMe, w.deps, { format })).status).toBe(400);
    expect((await call(handlePlayerHudMe, w.deps, { format: null })).json.format).toBe('cash');
    w.table.tournament = true;
    w.table.tournamentRow = { format_contract: 'spin-v1' };
    const seated = await call(handlePlayerHudMe, w.deps, { tableId: 't1', format: 'cash' });
    expect(seated.json).toMatchObject({ format: 'spin', family: 'nlh' });
    // the spin split of his table
    expect(w.formatAsked.at(-1)).toBe(`nlh|spin|${ME}|3h`);
    // a table he is not seated at leaves the named format standing
    const away = await call(handlePlayerHudMe, w.deps, { tableId: 't1', format: 'sng' }, AWAY);
    expect(away.json).toMatchObject({ userId: AWAY, format: 'sng', groups: [] });
  });

  it('waits a bounded moment for his format profile to load, then answers with what there is', async () => {
    const w = world();
    // it arrives during the third wait
    w.deps.sleep = async (ms) => {
      w.slept.push(ms);
      if (w.slept.length === 3)
        w.formatRows.set(`nlh|sng|${ME}|`, [row('openShove', 10, 5, 'Open Shove')]);
    };
    const r = await call(handlePlayerHudMe, w.deps, { format: 'sng' });
    expect(w.slept).toEqual([50, 50, 50]);
    expect(r.json.groups.map((g: { id: string }) => g.id)).toContain('shortStack');
    // it never arrives: eight waits of 50 ms and the lifetime groups
    const never = world();
    const late = await call(handlePlayerHudMe, never.deps, { format: 'sng' });
    expect(never.slept).toEqual(Array(8).fill(50));
    expect(late.status).toBe(200);
    expect(late.json.groups.length).toBeGreaterThan(0);
    expect(late.json.groups.map((g: { id: string }) => g.id)).not.toContain('shortStack');
    // with no lifetime profile there is nothing to wait for
    const none = world();
    none.profiles.clear();
    await call(handlePlayerHudMe, none.deps, { format: 'sng' });
    expect(none.slept).toEqual([]);
  });

  it('needs a session', async () => {
    expect((await call(handlePlayerHudMe, world().deps, {}, null)).status).toBe(401);
  });
});

describe('the router entry', () => {
  it('is not a HUD route: false, and nothing is written', async () => {
    const { res, captured } = mockRes();
    expect(await routePlayerHud('/hud/other', mockReq(), res, {})).toBe(false);
    expect(captured.ended).toBe(false);
  });

  it('DEFAULT OFF: with nothing published every HUD route is the 404 of a missing route', async () => {
    expect(process.env.PLAYER_VIP_HUD).toBeUndefined();
    resetEngineRuntimeSettingsForTests();
    expect(playerHudRollout()).toBe(0);
    for (const url of ['/hud/table', '/hud/player', '/hud/me']) {
      const { res, captured } = mockRes();
      const playerHudTable = vi.fn();
      expect(await routePlayerHud(url, mockReq(), res, { playerHudTable })).toBe(true);
      expect(captured.statusCode).toBe(404);
      expect(JSON.parse(captured.body ?? 'null')).toEqual({ error: 'Not Found' });
      expect(playerHudTable).not.toHaveBeenCalled();
    }
    expect(authenticateRequest).not.toHaveBeenCalled();
  });

  it('the environment variable turns nothing on; its one meaning is a hard off', async () => {
    const { playerHudOptionOn } = await import('../services/playerHud/PlayerHudOption.js');
    resetEngineRuntimeSettingsForTests();
    // nothing published: no value of the variable switches the HUD on, the old "on" included
    for (const value of ['on', '1', 'true', 'ON', 'yes', '']) {
      process.env.PLAYER_VIP_HUD = value;
      expect(playerHudOptionOn(), value).toBe(false);
      expect(playerHudRollout(), value).toBe(0);
    }
    // rollout 2 published: every value but the exact "off" leaves it in charge
    const store = createRuntimeSettingsStore({
      read: async () => ({ version: 7, settings: { 'playerHud.rollout': 2 } }),
      warn: () => undefined,
      log: () => undefined,
    });
    resetEngineRuntimeSettingsForTests(store);
    expect(await store.refresh()).toBe('applied');
    for (const value of ['on', 'OFF', 'no', '0', '']) {
      process.env.PLAYER_VIP_HUD = value;
      expect(playerHudRollout(), value).toBe(2);
    }
    delete process.env.PLAYER_VIP_HUD;
    expect(playerHudRollout()).toBe(2);
    process.env.PLAYER_VIP_HUD = 'off';
    expect(playerHudRollout()).toBe(0);
    expect(playerHudOptionOn()).toBe(false);
    delete process.env.PLAYER_VIP_HUD;
    resetEngineRuntimeSettingsForTests();
  });
});

describe('THE ROLLOUT GATE: 0 off, 1 beta list only, 2 every entitled seated player', () => {
  const STAFF = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const routes = [
    [handlePlayerHudTable, { tableId: 't1' }],
    [handlePlayerHudPlayer, { tableId: 't1', userId: P1 }],
    [handlePlayerHudMe, { tableId: 't1' }],
  ] as const;
  /** every route's answer for one caller, as the exact status and body text sent */
  async function answers(w: World, user: string | null) {
    const out: { status: number; body: string }[] = [];
    for (const [handler, body] of routes) {
      vi.mocked(authenticateRequest).mockResolvedValue(user ? { userId: user } : null);
      vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
      const { res, captured } = mockRes();
      await handler(mockReq(), res, w.deps);
      out.push({ status: captured.statusCode ?? 0, body: captured.body ?? '' });
    }
    return out;
  }
  const off = [
    { status: 404, body: JSON.stringify({ error: 'Not Found' }) },
    { status: 404, body: JSON.stringify({ error: 'Not Found' }) },
    { status: 404, body: JSON.stringify({ error: 'Not Found' }) },
  ];

  it('rollout 1: everyone NOT on the beta list (VIP, trial, lapsed, signed out, a staff account) gets the bytes of rollout 0', async () => {
    for (const kind of ['vip', 'trial', 'signed-out', 'lapsed', 'staff'] as const) {
      const w = world({ trialAllowance: 100 });
      if (kind === 'vip') Object.assign(w.membership, { is_vip: true, vip_tier: 'lifetime' });
      if (kind === 'lapsed')
        Object.assign(w.membership, { is_vip: true, vip_expires_at: '2020-01-01T00:00:00Z' });
      // a platform staff role is no longer a pass: only the list is
      w.membership.role = kind === 'staff' ? 'god' : 'player';
      // someone else is on the list; this caller is not
      w.beta.add(STAFF);
      const user = kind === 'signed-out' ? null : ME;
      w.option.rollout = 0;
      const atZero = await answers(w, user);
      expect(atZero, kind).toEqual(off);
      w.option.rollout = 1;
      const atOne = await answers(w, user);
      expect(atOne, kind).toEqual(atZero);
      // and nothing was done for him: no profile asked for, no viewer noted, no beta session, nothing metered,
      // not even a membership read
      expect(w.warm).not.toHaveBeenCalled();
      expect(w.entitled).not.toHaveBeenCalled();
      expect(w.warmFormats).not.toHaveBeenCalled();
      expect(w.formatAsked).toEqual([]);
      expect(w.betaServed).toEqual([]);
      expect(w.membershipReads.n).toBe(0);
      expect(dealt(w)).toBe(0);
      expect(w.meter.stats().noted).toBe(0);
    }
  });

  it('rollout 1: a listed caller is served by his entitlement (vip or trial), and a beta session is noted', async () => {
    for (const vip of [false, true]) {
      const w = world({ trialAllowance: 100 });
      w.option.rollout = 1;
      w.beta.add(ME);
      if (vip) Object.assign(w.membership, { is_vip: true, vip_tier: 'lifetime' });
      const t = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
      expect(t.status).toBe(200);
      expect(t.json).toMatchObject(
        vip ? { access: 'vip' } : { access: 'trial', trialHandsLeft: 100 }
      );
      expect(Object.keys(t.json.seats).sort()).toEqual([P1, P2]);
      expect(
        (await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 })).status
      ).toBe(200);
      expect((await call(handlePlayerHudMe, w.deps, { tableId: 't1' })).status).toBe(200);
      expect(w.betaServed).toEqual([NOW, NOW, NOW]);
    }
    // the entitlement still applies on top: a listed viewer whose trial is spent is locked, with no seats
    const w = world({ trialAllowance: 0 });
    w.option.rollout = 1;
    w.beta.add(ME);
    const locked = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(locked.status).toBe(200);
    expect(locked.json.access).toBe('locked');
    expect(locked.json.seats).toEqual({});
  });

  it("rollout 1: the list is asked for the token's user; a body cannot claim a place on it", async () => {
    const w = world();
    w.option.rollout = 1;
    w.beta.add(STAFF);
    const r = await call(handlePlayerHudTable, w.deps, {
      tableId: 't1',
      role: 'god',
      userId: STAFF,
      beta: true,
    });
    expect(r).toEqual({ status: 404, json: { error: 'Not Found' } });
  });

  it('rollout 1: a list that cannot be read serves nobody (fails closed to the 404)', async () => {
    const w = world();
    w.option.rollout = 1;
    w.deps.betaList = {
      has: async () => {
        throw new Error('database unavailable');
      },
    };
    expect(await answers(w, ME)).toEqual(off);
    expect(w.betaServed).toEqual([]);
  });

  it('rollout 2: every entitled seated player is served and no list is read; rollout 0 again is off for the list too', async () => {
    const w = world({ trialAllowance: 100 });
    w.option.rollout = 2;
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).json.access).toBe('trial');
    expect(w.betaServed).toEqual([]);
    expect(w.betaReads.n).toBe(0);
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' }, null)).status).toBe(401);
    w.option.rollout = 0;
    w.beta.add(ME);
    expect(await answers(w, ME)).toEqual(off);
    expect(w.betaReads.n).toBe(0);
  });

  it('switching 0 -> 1 -> 2 -> 0 takes effect on the next settings read, with no restart', async () => {
    let published: unknown = null;
    const settings: RuntimeSettingsStore = createRuntimeSettingsStore({
      read: async () => published,
      warn: () => undefined,
      log: () => undefined,
    });
    resetEngineRuntimeSettingsForTests(settings);
    setPlayerHudRolloutForTest(null);
    const w = world({ trialAllowance: 100 });
    // the handler reads the process's rollout, as production does
    w.deps.rollout = playerHudRollout;
    w.beta.add(STAFF);
    const status = async (user: string) =>
      (await call(handlePlayerHudTable, w.deps, { tableId: 't1' }, user)).status;
    // STAFF is listed and seated for this test; ME is seated and not listed
    Object.assign(w.table, { seatedUserIds: [...w.table.seatedUserIds, STAFF] });
    expect(playerHudRollout()).toBe(0);
    expect([await status(ME), await status(STAFF)]).toEqual([404, 404]);

    published = { version: 2, settings: { 'playerHud.rollout': 1 } };
    // not until the store has read it
    expect(playerHudRollout()).toBe(0);
    expect(await settings.refresh()).toBe('applied');
    expect(playerHudRollout()).toBe(1);
    expect([await status(ME), await status(STAFF)]).toEqual([404, 200]);

    published = { version: 3, settings: { 'playerHud.rollout': 2 } };
    expect(await settings.refresh()).toBe('applied');
    expect([await status(ME), await status(STAFF)]).toEqual([200, 200]);

    published = { version: 4, settings: { 'playerHud.rollout': 0 } };
    expect(await settings.refresh()).toBe('applied');
    expect([await status(ME), await status(STAFF)]).toEqual([404, 404]);

    // a version this engine refuses (a value out of range) leaves the last good rollout serving
    published = { version: 5, settings: { 'playerHud.rollout': 1 } };
    await settings.refresh();
    published = { version: 6, settings: { 'playerHud.rollout': 3 } };
    expect(await settings.refresh()).toBe('refused');
    expect(playerHudRollout()).toBe(1);
    // a version that leaves the key out returns it to the compiled default: off
    published = { version: 7, settings: { 'lightning.fastFoldMedianMs': 650 } };
    expect(await settings.refresh()).toBe('applied');
    expect(playerHudRollout()).toBe(0);
    resetEngineRuntimeSettingsForTests();
  });

  it('through the router: rollout 0 is answered before authentication and before any table lookup', async () => {
    setPlayerHudRolloutForTest(0);
    const { res, captured } = mockRes();
    const playerHudTable = vi.fn();
    await routePlayerHud('/hud/table', mockReq(), res, { playerHudTable });
    expect([captured.statusCode, captured.body]).toEqual([
      404,
      JSON.stringify({ error: 'Not Found' }),
    ]);
    expect(authenticateRequest).not.toHaveBeenCalled();
    setPlayerHudRolloutForTest(null);
  });
});

describe('lane ENGINE-GAMES: every game, the club switch and the plate choice', () => {
  it('a PLO6 table uses shared format evidence for its rates, hands and confidence', async () => {
    const w = world();
    w.membership.is_vip = true;
    w.table.variant = 'plo6';
    formatCounts(pair(w, 'cash', P1, 'plo6'), [
      row('vpip', 40, 10),
      row('pfr', 40, 8),
      row('threeBet', 10, 1),
    ]);
    pair(w, 'cash', P1, 'plo6').hands = 120;
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ family: 'plo6', format: 'cash', access: 'vip' });
    // P2's format profile is not loaded yet: left out, there on a later request
    expect(Object.keys(r.json.seats)).toEqual([P1]);
    expect(r.json.seats[P1]).toMatchObject({ hands: 120, confidence: 2 });
    expect(r.json.seats[P1].plate.map((s: { id: string }) => s.id)).toEqual([
      'vpip',
      'pfr',
      'threeBet',
      'foldTo3Bet',
    ]);
    expect(r.json.seats[P1].plate[0]).toMatchObject({ pct: 25, n: 40, tone: null });
    expect(r.json.seats[P1].plate[2]).toMatchObject({ pct: null, n: 10 });
    // the lifetime store is never asked for a game it does not keep
    expect(w.warm).not.toHaveBeenCalled();
    const p = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(p.json).toMatchObject({ family: 'plo6', hands: 120, confidence: 2 });
    expect(p.json.groups.map((g: { id: string }) => g.id)).toEqual(['preflop']);
  });

  it('the club switch: "HUD Is Off At This Table" on both routes, before entitlement; /hud/me is untouched', async () => {
    const w = world({ trialAllowance: 3 });
    let off: boolean | null = true;
    w.deps.tableSwitch = { hudOff: async () => off };
    const refusal = { status: 403, json: { success: false, error: 'HUD Is Off At This Table' } };
    expect(await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).toEqual(refusal);
    expect(await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 })).toEqual(
      refusal
    );
    expect(w.membershipReads.n).toBe(0);
    expect((await call(handlePlayerHudMe, w.deps, { tableId: 't1' })).status).toBe(200);
    off = null;
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).status).toBe(503);
    off = false;
    expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1' })).status).toBe(200);
  });

  it('anonymous cash and Lightning tables: 403 "HUD Is Off At This Table" with zero stats and zero trial spend', async () => {
    for (const kind of ['cash', 'lightning'] as const) {
      const w = world({ trialAllowance: 5 });
      w.table.anonymous = true;
      if (kind === 'lightning') {
        w.table.handCount = 0;
        w.table.handId = 'lightning-hand-1';
      }
      // Even if the club/table switch says ON (or is absent), anonymous tables never serve opponent stats
      w.deps.tableSwitch = { hudOff: async () => false };
      const refusal = { status: 403, json: { success: false, error: 'HUD Is Off At This Table' } };
      expect(await call(handlePlayerHudTable, w.deps, { tableId: 't1' }), kind).toEqual(refusal);
      expect(
        await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 }),
        kind
      ).toEqual(refusal);
      expect(w.membershipReads.n, kind).toBe(0);
      expect(w.warm, kind).not.toHaveBeenCalled();
      expect(w.entitled, kind).not.toHaveBeenCalled();
      expect(dealt(w), kind).toBe(0);
      expect(w.entitlement.trialHandsUsed(ME), kind).toBe(0);
      expect(w.meter.stats().noted, kind).toBe(0);
      // Caller's own stats (/hud/me) never name another player and remain available
      const me = await call(handlePlayerHudMe, w.deps, { tableId: 't1' });
      expect(me.status, kind).toBe(200);
      expect(me.json.userId, kind).toBe(ME);
    }
  });

  it('the plate choice: allowed ids in order, at most six; anything else is a 400; nothing is stored', async () => {
    const w = world();
    w.membership.is_vip = true;
    const r = await call(handlePlayerHudTable, w.deps, { tableId: 't1', plate: ['wtsd', 'vpip'] });
    expect(r.json.seats[P1].plate.map((s: { id: string }) => s.id)).toEqual(['wtsd', 'vpip']);
    const again = await call(handlePlayerHudTable, w.deps, { tableId: 't1' });
    expect(again.json.seats[P1].plate.map((s: { id: string }) => s.id)).toEqual([
      'vpip',
      'pfr',
      'threeBet',
      'af',
    ]);
    // The HUD seat box asks for six (2026-12-07).
    const six = ['vpip', 'pfr', 'threeBet', 'af', 'cbetFlop', 'wtsd'];
    const box = await call(handlePlayerHudTable, w.deps, { tableId: 't1', plate: six });
    expect(box.json.seats[P1].plate.map((s: { id: string }) => s.id)).toEqual(six);
    for (const plate of [[...six, 'wsd'], ['shove'], ['vpip', 'vpip'], 'vpip'])
      expect((await call(handlePlayerHudTable, w.deps, { tableId: 't1', plate })).status).toBe(400);
    w.table.tournament = true;
    const t = await call(handlePlayerHudTable, w.deps, { tableId: 't1', plate: ['shove', 'af'] });
    expect(t.json.seats[P1].plate.map((s: { id: string }) => s.id)).toEqual(['shove', 'af']);
  });
});

describe('POST /hud/player and /hud/me: By Position and Today (wave 3 lane D)', () => {
  const withExtras = (w: World) => {
    const asked: string[] = [];
    w.deps.formats.positionStats = (u, f) => {
      asked.push(`position|${f}|${u}`);
      return [row('vpip@BTN', 600, 300), row('pfr@BTN', 600, 120)];
    };
    w.deps.formats.todayStats = (u, f) => {
      asked.push(`today|${f}|${u}`);
      return { hands: 2_000, rows: [row('vpip', 40, 10), row('wtsd', 5, 2)] };
    };
    return asked;
  };

  it('an entitled viewer gets both blocks for a seated opponent, capped at the shared sample bands', async () => {
    const w = world();
    w.membership.is_vip = true;
    const asked = withExtras(w);
    const p = pair(w);
    p.hands = 2400;
    Object.assign(p.c, {
      'p:vpip@BTN': [600, 300],
      'p:pfr@BTN': [600, 120],
      'd:2027-01-15:hands': [2000, 2000],
      'd:2027-01-15:vpip': [40, 10],
      'd:2027-01-15:wtsd': [5, 2],
    });
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(r.status).toBe(200);
    expect(asked).toEqual([]);
    expect(r.json.byPosition.map((p: { id: string }) => p.id)).toEqual([
      'EP',
      'MP',
      'CO',
      'BTN',
      'SB',
      'BB',
    ]);
    expect(r.json.byPosition[3]).toEqual({
      id: 'BTN',
      vpip: { pct: 50, n: 200 },
      pfr: { pct: 20, n: 200 },
      threeBet: { pct: null, n: 0 },
    });
    expect(r.json.today).toEqual({
      day: '2027-01-15',
      hands: 500,
      vpip: { pct: 25, n: 40 },
      pfr: { pct: null, n: 0 },
      threeBet: { pct: null, n: 0 },
      wtsd: { pct: null, n: 5 },
    });
  });

  it('a locked viewer gets neither, and neither is asked for', async () => {
    const w = world({ trialAllowance: 0 });
    const asked = withExtras(w);
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(r.json.byPosition).toBeUndefined();
    expect(r.json.today).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it('a loaded pair with no observations today shows zero today and omits position splits', async () => {
    const w = world();
    w.membership.is_vip = true;
    const r = await call(handlePlayerHudPlayer, w.deps, { tableId: 't1', userId: P1 });
    expect(r.json.groups.length).toBeGreaterThan(0);
    expect('byPosition' in r.json).toBe(false);
    expect(r.json.today.hands).toBe(0);
  });

  it('a player sees his own By Position and Today on /hud/me, with true counts', async () => {
    const w = world({ trialAllowance: 0 });
    const asked = withExtras(w);
    const r = await call(handlePlayerHudMe, w.deps, { format: 'cash', family: 'nlh' });
    expect(r.status).toBe(200);
    expect(asked).toEqual([`position|nlh|${ME}`, `today|nlh|${ME}`]);
    // his own numbers, true counts: no band on /hud/me
    expect(r.json.today.hands).toBe(2_000);
    expect(r.json.byPosition[3].vpip).toEqual({ pct: 50, n: 600 });
  });
});
