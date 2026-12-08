/**
 * LAW (Smarter HUD wave 3, 2026-12-06; contract rule 6, PlayerHudContract.ts): no OPPONENT count a client receives
 * passes its band. On every opponent-facing route (/hud/table, /hud/player) every `hands` is at most
 * PLAYER_HUD_HANDS_SHOWN_CAP (500) and every statistic `n` at most PLAYER_HUD_SAMPLE_SHOWN_CAP (200), for ANY profile
 * size and every seat, by one formula with no per-seat branch. Rates and the confidence meter still come from the full
 * sample. /hud/me, the viewer's OWN profile, carries his true counts (lead ruling 2026-12-06: his own numbers cannot
 * tell him which seat is which, and his own leak rules need samples past 200).
 *
 * Why: measured in production on 2026-12-06, the house-operated accounts' median lifetime hand count was 7,902 and
 * people's 66. An exact count would tell a sharp player which seats are which (CLAUDE.md 10.5 and the owner's HUD
 * rule: nothing may let a client infer that).
 *
 * The wave 3 popup blocks By Position and Today (lane D) are held to the same band on the opponent routes and sent
 * true on /hud/me: they are built from full counts and banded at the same send point.
 */
import { observedPacketFixture } from './_playerHudObservedFixture.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  emptyHudProfile,
  type OpponentHudProfile,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import { buildPlayerHudFormatSeat } from './PlayerHudFormatBuilder.js';
import {
  PLAYER_HUD_HANDS_SHOWN_CAP,
  PLAYER_HUD_SAMPLE_SHOWN_CAP,
  type PlayerHudSeat,
} from './PlayerHudContract.js';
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
import { PLAYER_HUD_POSITION_KEYS, PLAYER_HUD_TODAY_STATS } from './PlayerHudPositionToday.js';
import {
  playerHudShownHands,
  playerHudShownSample,
  playerHudShownSeat,
  playerHudShownTablePacket,
} from './PlayerHudSampleBands.js';
import { SERVER_SRC, executableTokens, parameterNames } from './_playerHudSourceScan.js';

vi.mock('../../http/auth.js', () => ({
  authenticateRequest: vi.fn(async () => ({ userId: 'me' })),
}));
vi.mock('../../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const AT = 1_800_000_500_000;
/** profile sizes from nothing to far past both bands */
const SIZES = [0, 1, 19, 199, 200, 201, 499, 500, 501, 7_902, 250_000];

/** a lifetime profile whose every count scales with `hands` (rates fixed: VPIP 30%, PFR 20%, ...) */
function profile(user: string, hands: number): OpponentHudProfile {
  const p = emptyHudProfile(user, 'nlh');
  const f = (share: number) => Math.round(hands * share);
  p.hands = hands;
  p.recAt = AT;
  p.life = {
    'pf.vpip': [hands, f(0.3)],
    'pf.pfr': [hands, f(0.2)],
    'pf.3bet': [f(0.3), f(0.03)],
    'pf.vpip@BTN': [f(0.2), f(0.1)],
    'f.betCk': [f(0.3), f(0.12)],
    'f.rBet': [f(0.2), f(0.02)],
    'f.cbet': [f(0.15), f(0.08)],
    'sd.wtsd': [f(0.35), f(0.1)],
    'sd.wsd': [f(0.1), f(0.05)],
  };
  p.rec = { 'pf.vpip': [Math.min(hands, 50), Math.min(f(0.3), 15)] };
  p.xc = {
    'pf.vpip.sh.opps': hands,
    'pf.vpip.sh.hits': f(0.3),
    'f.cbr.hu.small.opps': f(0.05),
    'f.cbr.hu.small.fold': f(0.02),
    'pf.bvo.sh.opps': f(0.04),
    'pf.bvo.sh.fold': f(0.02),
  };
  return p;
}
function formatRows(user: string, hands: number, group: 'tournament' | 'spin') {
  const p = emptyPlayerHudFormatProfile(user, 'nlh', group);
  p.hands = hands;
  for (const key of playerHudFormatCounterKeys(group)) p.c[key] = [hands, Math.round(hands * 0.4)];
  return p;
}
function versusRows(viewer: string, opponent: string, hands: number) {
  const p = emptyPlayerHudVersusProfile(viewer, opponent, 'nlh');
  p.hands = hands;
  for (const key of PLAYER_HUD_VERSUS_KEYS) p.c[key] = [hands, Math.round(hands * 0.4)];
  return p;
}

/** every (path, value) of a `hands` or `n` key anywhere in a packet */
function counts(
  x: unknown,
  path = '$',
  out: [string, string, number][] = []
): [string, string, number][] {
  if (Array.isArray(x)) x.forEach((v, i) => counts(v, `${path}[${i}]`, out));
  else if (x && typeof x === 'object')
    for (const [k, v] of Object.entries(x)) {
      if ((k === 'hands' || k === 'n') && typeof v === 'number') out.push([`${path}.${k}`, k, v]);
      counts(v, `${path}.${k}`, out);
    }
  return out;
}

type Served = { opponent: unknown[]; me: unknown[] };
async function serveEverything(size: number): Promise<Served> {
  const { handlePlayerHudTable, handlePlayerHudPlayer, handlePlayerHudMe } =
    await import('../../handlers/playerHud.js');
  const { readBody } = await import('../../http/body.js');
  const { mockReq, mockRes } = await import('../../handlers/_testHelpers.js');
  const seated = ['me', 'p1', 'p2'];
  const contracts: Record<string, string | null> = {
    cash: null,
    mtt: 'mtt-v2',
    sng: 'sng-v1',
    spin: 'spin-v1',
    sat: 'seat-first-satellite-v1',
    plo6: null,
  };
  const deps = {
    gameServer: {
      playerHudTable: (tableId: string) => ({
        variant: tableId === 'plo6' ? 'plo6' : 'nlh',
        tournament: contracts[tableId] !== null,
        tournamentRow: contracts[tableId] ? { format_contract: contracts[tableId] } : null,
        seatedUserIds: seated,
        handCount: 4,
      }),
    },
    formats: {
      observedProfile: observedPacketFixture(size, AT, (u) => profile(u, size)),
      noteEntitledViewer: vi.fn(),
      warm: vi.fn(),
      formatSeatStats: (u: string, _f: string, format: string, sz?: '3h' | 'hu') =>
        playerHudFormatCountRows(
          formatRows(u, size, format === 'spin' ? 'spin' : 'tournament'),
          sz
        ),
      formatHands: () => size,
      versusStats: (viewer: string, opponent: string) =>
        playerHudVersusCountRows(versusRows(viewer, opponent, size)),
      // By Position and Today (wave 3 lane D): every count scales with the profile size
      positionStats: () =>
        PLAYER_HUD_POSITION_KEYS.map((id) => ({
          id,
          label: id,
          n: size,
          hits: Math.round(size * 0.3),
        })),
      todayStats: () => ({
        hands: size,
        rows: PLAYER_HUD_TODAY_STATS.map((id) => ({
          id,
          label: id,
          n: size,
          hits: Math.round(size * 0.3),
        })),
      }),
    },
    sleep: async () => undefined,
    store: { warm: vi.fn(), profile: (u: string) => profile(u, size), familyPriors: () => ({}) },
    entitlement: {
      viewer: async () => ({ known: true, vip: true, lapsed: false }),
      access: async () => ({ access: 'vip' as const }),
      noteServed: () => undefined,
    },
    rollout: () => 2 as const,
    betaList: { has: async () => false },
    rateLimit: () => true,
    now: () => AT,
  };
  const asked: (readonly [typeof handlePlayerHudTable, object])[] = [];
  for (const tableId of Object.keys(contracts))
    asked.push(
      [handlePlayerHudTable, { tableId }],
      [handlePlayerHudTable, { tableId, plate: ['vpip', 'pfr', 'threeBet'] }],
      [handlePlayerHudPlayer, { tableId, userId: 'p1' }],
      [handlePlayerHudMe, { tableId }]
    );
  for (const format of ['cash', 'tournament', 'sng', 'spin', 'satellite'])
    asked.push([handlePlayerHudMe, { format }]);
  const served: Served = { opponent: [], me: [] };
  for (const [handler, body] of asked) {
    vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
    const { res, captured } = mockRes();
    await handler(mockReq(), res, deps);
    expect(captured.statusCode, JSON.stringify(body)).toBe(200);
    (handler === handlePlayerHudMe ? served.me : served.opponent).push(
      JSON.parse(captured.body ?? 'null')
    );
  }
  return served;
}

describe('LAW: a HUD count a client receives never passes its band', () => {
  it('the bands are 500 hands and a sample of 200, and the client mirrors them', () => {
    expect(PLAYER_HUD_HANDS_SHOWN_CAP).toBe(500);
    expect(PLAYER_HUD_SAMPLE_SHOWN_CAP).toBe(200);
    const client = readFileSync(
      join(SERVER_SRC, '..', '..', 'src', 'services', 'playerHud', 'playerHudTypes.ts'),
      'utf8'
    );
    expect(client).toMatch(/export const PLAYER_HUD_HANDS_SHOWN_CAP = 500;/);
    expect(client).toMatch(/export const PLAYER_HUD_SAMPLE_SHOWN_CAP = 200;/);
  });

  it('on every opponent route and format, for every profile size, no hands passes 500 and no n passes 200', async () => {
    for (const size of SIZES) {
      const packets = (await serveEverything(size)).opponent;
      const all = packets.flatMap((p) => counts(p));
      expect(all.length, `size ${size}`).toBeGreaterThan(50);
      for (const [path, key, value] of all) {
        const cap = key === 'hands' ? PLAYER_HUD_HANDS_SHOWN_CAP : PLAYER_HUD_SAMPLE_SHOWN_CAP;
        expect(value, `size ${size} ${path}`).toBeLessThanOrEqual(cap);
        expect(value, `size ${size} ${path}`).toBeGreaterThanOrEqual(0);
      }
      // the big profiles really reach the band (so the clamp, not a small fixture, is what is proved)
      if (size >= 7_902) {
        // By Position and Today are in the popups and banded like everything else
        const popups = packets.filter(
          (p): p is { byPosition: unknown[]; today: { hands: number } } =>
            !!p && typeof p === 'object' && 'today' in p && 'byPosition' in p
        );
        expect(popups.length, `size ${size}`).toBeGreaterThan(0);
        for (const p of popups) {
          expect(p.today.hands).toBe(PLAYER_HUD_HANDS_SHOWN_CAP);
          expect(counts(p.byPosition).every(([, , v]) => v === PLAYER_HUD_SAMPLE_SHOWN_CAP)).toBe(
            true
          );
        }
        expect(all.some(([, k, v]) => k === 'hands' && v === PLAYER_HUD_HANDS_SHOWN_CAP)).toBe(
          true
        );
        expect(all.some(([, k, v]) => k === 'n' && v === PLAYER_HUD_SAMPLE_SHOWN_CAP)).toBe(true);
      }
    }
  });

  it('below the band a count is sent exactly; rates and confidence still use the full sample', async () => {
    const small = (await serveEverything(66)).opponent[0] as {
      seats: Record<string, PlayerHudSeat>;
    };
    expect(small.seats.p1.hands).toBe(66);
    const big = (await serveEverything(7_902)).opponent[0] as {
      seats: Record<string, PlayerHudSeat>;
    };
    expect(big.seats.p1.hands).toBe(500);
    // confidence 3 (solid) is earned at 500 hands and kept: it is computed before the band
    expect(big.seats.p1.confidence).toBe(3);
    // every rate equals the unbanded builder's, to the decimal
    const raw = buildPlayerHudFormatSeat(profile('p1', 7_902), {}, 'cash', AT, null);
    expect(big.seats.p1.plate.map((s) => [s.id, s.pct, s.tone, s.trend, s.mid ?? null])).toEqual(
      raw.plate.map((s) => [s.id, s.pct, s.tone, s.trend, s.mid ?? null])
    );
    expect(raw.hands).toBe(7_902);
  });

  it('one formula for every seat: the band reads no seat key and no kind of player', () => {
    const seat = (hands: number, n: number): PlayerHudSeat => ({
      hands,
      confidence: 3,
      plate: [{ id: 'vpip', label: 'VPIP', pct: 30, n, tone: 'mid', trend: null, mid: 25 }],
    });
    const packet = (seats: Record<string, PlayerHudSeat>) => ({
      v: 1 as const,
      tableId: 't',
      family: 'nlh',
      format: 'cash' as const,
      access: 'vip' as const,
      seats,
    });
    const a = seat(7_902, 3_000);
    const b = seat(66, 41);
    const one = playerHudShownTablePacket(packet({ x: a, y: b }));
    const swapped = playerHudShownTablePacket(packet({ y: a, x: b }));
    expect(one.seats.x).toEqual(swapped.seats.y);
    expect(one.seats.y).toEqual(swapped.seats.x);
    expect(one.seats.x).toEqual(playerHudShownSeat(a));
    // whatever else is stuck on a seat, the same counts give the same answer
    const marked = Object.assign(seat(7_902, 3_000), { is_horse: true, kind: 'horse' });
    expect(playerHudShownSeat(marked).hands).toBe(playerHudShownSeat(a).hands);
    expect(playerHudShownSeat(marked).plate).toEqual(playerHudShownSeat(a).plate);
    for (const v of [-5, 0, 0.4, 66, 199.6, 200, 201, 500, 501, 1e9, Number.NaN, Infinity]) {
      expect(playerHudShownHands(v)).toBe(
        Number.isFinite(v) ? Math.min(500, Math.max(0, Math.round(v))) : 0
      );
      expect(playerHudShownSample(v)).toBe(
        Number.isFinite(v) ? Math.min(200, Math.max(0, Math.round(v))) : 0
      );
    }
    const file = join(SERVER_SRC, 'services', 'playerHud', 'PlayerHudSampleBands.ts');
    expect(parameterNames(file, 'playerHudShownSeat')).toEqual(['seat']);
    expect(parameterNames(file, 'playerHudShownTablePacket')).toEqual(['packet']);
    expect(parameterNames(file, 'playerHudShownPlayerPacket')).toEqual(['packet']);
    // the only identifiers that could tell seats apart are absent from the band's code
    const ids = executableTokens(file).map((t) => t.text);
    for (const forbidden of [
      'viewer',
      'tableId',
      'userId',
      'access',
      'family',
      'format',
      'confidence',
    ])
      expect(ids, forbidden).not.toContain(forbidden);
  });

  it('/hud/me returns the viewer his own TRUE counts, past both bands', async () => {
    for (const size of [0, 66, 7_902, 250_000]) {
      const me = (await serveEverything(size)).me;
      const all = me.flatMap((p) => counts(p));
      expect(all.length, `size ${size}`).toBeGreaterThan(20);
      // every own packet says his real lifetime (or format) hand count, never the band
      for (const p of me) expect((p as { hands: number }).hands, `size ${size}`).toBe(size);
      if (size >= 7_902) {
        // his own By Position and Today are true counts too
        for (const p of me as { today?: { hands: number }; byPosition?: unknown[] }[]) {
          expect(p.today?.hands, `size ${size}`).toBe(size);
          expect(counts(p.byPosition).every(([, , v]) => v === size)).toBe(true);
        }
        expect(all.some(([, k, v]) => k === 'hands' && v > PLAYER_HUD_HANDS_SHOWN_CAP)).toBe(true);
        expect(all.some(([, k, v]) => k === 'n' && v > PLAYER_HUD_SAMPLE_SHOWN_CAP)).toBe(true);
      }
    }
  });

  it('the opponent routes answer through a band and only /hud/me answers unbanded', () => {
    const file = join(SERVER_SRC, 'handlers', 'playerHud.ts');
    const source = readFileSync(file, 'utf8');
    const body = (fn: string) => {
      const start = source.indexOf(`export async function ${fn}(`);
      return source.slice(start, source.indexOf('\n}\n', start));
    };
    const sendsOf = (fn: string) =>
      [...body(fn).matchAll(/sendJSON\(\s*res,\s*200,\s*([A-Za-z]+)/g)].map((m) => m[1]);
    expect(sendsOf('handlePlayerHudTable')).toEqual(['playerHudShownTablePacket']);
    expect(sendsOf('handlePlayerHudPlayer')).toEqual(['playerHudShownPlayerPacket']);
    expect(sendsOf('handlePlayerHudMe')).toEqual(['playerPacket']);
    // no other 200 answer exists in the file
    expect([...source.matchAll(/sendJSON\(\s*res,\s*200,/g)].length).toBe(3);
  });
});
