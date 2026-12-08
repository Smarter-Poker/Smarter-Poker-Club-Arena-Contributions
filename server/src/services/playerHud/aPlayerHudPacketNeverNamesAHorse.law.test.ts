/**
 * LAW (owner order December 3, 2026, quoted in docs/player-hud/BRIEF.md): nothing in the Smarter HUD says, or
 * lets a reader work out, which seat is a simulated player. One formula, real counts, for every seat.
 *
 * 1. No executable token (identifier or string literal; comments are not code) of any engine-side HUD source says
 *    horse, bot, isHorse or is_horse.
 * 2. No key and no printed text of a packet the handlers send says any of those, nor ai, house or sim.
 * 3. The builder's inputs are (profile, priors, format, at): no kind-of-player input exists, and two profiles
 *    with the same counts give the same output whoever they belong to and whatever else is stuck on them.
 * 4. (lane ENGINE-INTEGRATE) The same holds for the format and versus adapter (its inputs are the builder's four
 *    plus rows of raw counts), for the Short Stack and Versus You groups of a served packet on every format, and
 *    for the usage meter.
 */
import { observedPacketFixture } from './_playerHudObservedFixture.js';
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import {
  emptyHudProfile,
  type OpponentHudProfile,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import {
  buildPlayerHudGroups,
  buildPlayerHudSeat,
  PLAYER_HUD_STAT_SPECS,
} from './PlayerHudBuilder.js';
import {
  buildPlayerHudFormatGroups,
  buildPlayerHudFormatSeat,
  buildPlayerHudShortStackGroup,
  buildPlayerHudVersusGroup,
} from './PlayerHudFormatBuilder.js';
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
import {
  SERVER_SRC,
  executableTokens,
  parameterNames,
  playerHudSourceFiles,
} from './_playerHudSourceScan.js';

vi.mock('../../http/auth.js', () => ({
  authenticateRequest: vi.fn(async () => ({ userId: 'me' })),
}));
vi.mock('../../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const FORBIDDEN_IN_CODE = /horse|is_?horse|(^|[^a-z])bots?([^a-z]|$)|[a-z]Bots?([A-Z_]|$)/i;
/** a key or label split into its words: camelCase, snake_case, spaces and punctuation */
const words = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const FORBIDDEN_WORDS = new Set([
  'horse',
  'horses',
  'bot',
  'bots',
  'ai',
  'house',
  'sim',
  'ishorse',
]);

function profile(user: string): OpponentHudProfile {
  const p = emptyHudProfile(user, 'nlh');
  p.hands = 320;
  p.recAt = 1_800_000_000_000;
  p.life = {
    'pf.vpip': [320, 96],
    'pf.pfr': [320, 60],
    'pf.3bet': [90, 9],
    'pf.vpip@BTN': [60, 30],
    'f.betCk': [100, 40],
    'f.rBet': [50, 5],
    'f.cbet': [40, 22],
    'sd.wtsd': [120, 30],
    'sd.wsd': [30, 16],
  };
  p.rec = { 'pf.vpip': [50, 20] };
  p.xc = {
    'pf.vpip.sh.opps': 320,
    'pf.vpip.sh.hits': 96,
    'f.cbr.hu.small.opps': 9,
    'f.cbr.hu.small.fold': 4,
    'pf.bvo.sh.opps': 12,
    'pf.bvo.sh.fold': 6,
  };
  return p;
}

/** a format profile with an opportunity under every counter key it may hold */
function allFormatRows(user: string, group: 'tournament' | 'spin' = 'spin') {
  const p = emptyPlayerHudFormatProfile(user, 'nlh', group);
  p.hands = 50;
  for (const key of playerHudFormatCounterKeys(group)) p.c[key] = [10, 4];
  return p;
}
/** a versus profile with an opportunity under every counter */
function allVersusRows(viewer: string, opponent: string) {
  const p = emptyPlayerHudVersusProfile(viewer, opponent, 'nlh');
  p.hands = 30;
  for (const key of PLAYER_HUD_VERSUS_KEYS) p.c[key] = [30, 12];
  return p;
}

describe('LAW: a player HUD packet never names a Horse', () => {
  it('scans at least the builder, the entitlement, the contract and the handler', () => {
    const files = playerHudSourceFiles().map((f) => f.slice(SERVER_SRC.length + 1));
    for (const needed of [
      'services/playerHud/PlayerHudBuilder.ts',
      'services/playerHud/PlayerHudContract.ts',
      'services/playerHud/PlayerHudEntitlement.ts',
      'services/playerHud/PlayerHudTable.ts',
      'services/playerHud/PlayerHudOption.ts',
      'services/playerHud/PlayerHudFormatBuilder.ts',
      'services/playerHud/PlayerHudUsageMeter.ts',
      'services/playerHud/PlayerHudFormatStore.ts',
      'services/playerHud/PlayerHudFormatProfile.ts',
      'services/playerHud/PlayerHudVersusProfile.ts',
      'services/playerHud/PlayerHudFormatCounters.ts',
      // lane ENGINE-GAMES
      'services/playerHud/PlayerHudFamilies.ts',
      'services/playerHud/PlayerHudGames.ts',
      'services/playerHud/PlayerHudSeated.ts',
      'services/playerHud/PlayerHudTableSwitch.ts',
      'handlers/playerHud.ts',
    ])
      expect(files).toContain(needed);
  });

  it('no executable token of an engine-side HUD source says horse, bot, isHorse or is_horse', () => {
    const hits: string[] = [];
    for (const file of playerHudSourceFiles())
      for (const t of executableTokens(file))
        if (FORBIDDEN_IN_CODE.test(t.text)) hits.push(`${t.file}:${t.line} ${t.kind} ${t.text}`);
    expect(hits).toEqual([]);
  });

  it('the scan itself sees code and skips comments', () => {
    const tokens = executableTokens(
      join(SERVER_SRC, 'services', 'playerHud', 'PlayerHudBuilder.ts')
    );
    expect(tokens.some((t) => t.kind === 'identifier' && t.text === 'buildPlayerHudSeat')).toBe(
      true
    );
    expect(tokens.some((t) => t.kind === 'string' && t.text === 'pf.vpip')).toBe(true);
    expect(FORBIDDEN_IN_CODE.test('is_horse')).toBe(true);
    expect(FORBIDDEN_IN_CODE.test('isHorse')).toBe(true);
    expect(FORBIDDEN_IN_CODE.test('seatBot')).toBe(true);
    expect(FORBIDDEN_IN_CODE.test('a bot')).toBe(true);
    expect(FORBIDDEN_IN_CODE.test('bottom')).toBe(false);
    expect(FORBIDDEN_IN_CODE.test('both')).toBe(false);
  });

  it('the builder takes a profile, priors, a format and a clock, and nothing else', () => {
    const file = join(SERVER_SRC, 'services', 'playerHud', 'PlayerHudBuilder.ts');
    expect(parameterNames(file, 'buildPlayerHudSeat')).toEqual([
      'profile',
      'priors',
      'format',
      'at',
    ]);
    expect(parameterNames(file, 'buildPlayerHudGroups')).toEqual([
      'profile',
      'priors',
      'format',
      'at',
    ]);
    expect(buildPlayerHudSeat.length).toBe(4);
    expect(buildPlayerHudGroups.length).toBe(4);
  });

  it('the format and versus adapter takes the same four and rows of raw counts, and nothing else', () => {
    const file = join(SERVER_SRC, 'services', 'playerHud', 'PlayerHudFormatBuilder.ts');
    expect(parameterNames(file, 'buildPlayerHudFormatSeat')).toEqual([
      'profile',
      'priors',
      'format',
      'at',
      'formatRows',
      // lane ENGINE-GAMES: the viewer's plate choice, a list of statistic ids checked against an allow-list
      'plateChoice',
    ]);
    // lane ENGINE-GAMES: the games without a lifetime profile take a format, rows of counts, a hand count and the
    // plate choice; nothing about whose they are
    expect(parameterNames(file, 'buildPlayerHudFormatOnlySeat')).toEqual([
      'format',
      'formatRows',
      'hands',
      'plateChoice',
    ]);
    expect(parameterNames(file, 'buildPlayerHudFormatOnlyGroups')).toEqual([
      'format',
      'formatRows',
    ]);
    expect(parameterNames(file, 'playerHudPlateChoice')).toEqual(['raw', 'family', 'format']);
    expect(parameterNames(file, 'buildPlayerHudFormatGroups')).toEqual([
      'profile',
      'priors',
      'format',
      'at',
      'formatRows',
      'versusRows',
    ]);
    expect(parameterNames(file, 'buildPlayerHudShortStackGroup')).toEqual(['formatRows']);
    expect(parameterNames(file, 'buildPlayerHudVersusGroup')).toEqual(['versusRows', 'priors']);
    // the rows are id, label, opportunities and hits: nothing about whose they are
    expect(Object.keys(playerHudFormatCountRows(allFormatRows('x'))[0]).sort()).toEqual([
      'hits',
      'id',
      'label',
      'n',
    ]);
  });

  it('the same counts give the same format plate, Short Stack and Versus You, whoever holds them', () => {
    const at = 1_800_000_500_000;
    const a = profile('11111111-1111-4111-8111-111111111111');
    const marked = Object.assign(profile('33333333-3333-4333-8333-333333333333'), {
      is_horse: true,
      isHorse: true,
      kind: 'horse',
    });
    const rowsOf = (user: string) => playerHudFormatCountRows(allFormatRows(user), '3h');
    const vsOf = (viewer: string, opponent: string) =>
      playerHudVersusCountRows(allVersusRows(viewer, opponent));
    for (const format of ['tournament', 'sng', 'spin', 'satellite'] as const) {
      expect(buildPlayerHudFormatSeat(marked, {}, format, at, rowsOf('m'))).toEqual(
        buildPlayerHudFormatSeat(a, {}, format, at, rowsOf('a'))
      );
      expect(
        buildPlayerHudFormatGroups(marked, {}, format, at, rowsOf('m'), vsOf('v1', 'm'))
      ).toEqual(buildPlayerHudFormatGroups(a, {}, format, at, rowsOf('a'), vsOf('v2', 'a')));
    }
  });

  it('the same counts give the same plate and popup, whoever holds them and whatever is stuck on them', () => {
    const a = profile('11111111-1111-4111-8111-111111111111');
    const b = profile('22222222-2222-4222-8222-222222222222');
    const marked = Object.assign(profile('33333333-3333-4333-8333-333333333333'), {
      is_horse: true,
      isHorse: true,
      kind: 'horse',
    });
    const at = 1_800_000_500_000;
    for (const p of [b, marked]) {
      expect(buildPlayerHudSeat(p, {}, 'cash', at)).toEqual(buildPlayerHudSeat(a, {}, 'cash', at));
      expect(buildPlayerHudGroups(p, {}, 'cash', at)).toEqual(
        buildPlayerHudGroups(a, {}, 'cash', at)
      );
    }
  });

  it('no key and no printed text of a served packet names one', async () => {
    const { handlePlayerHudTable, handlePlayerHudPlayer, handlePlayerHudMe } =
      await import('../../handlers/playerHud.js');
    const { readBody } = await import('../../http/body.js');
    const { mockReq, mockRes } = await import('../../handlers/_testHelpers.js');
    const seated = ['me', 'p1', 'p2'];
    // one cash table and one table of every tournament format, so every group and label a packet can carry is
    // served: the lifetime groups, Short Stack (every total and every band, whole and split) and Versus You
    const contracts: Record<string, string | null> = {
      cash: null,
      mtt: 'mtt-v2',
      sng: 'sng-v1',
      spin: 'spin-v1',
      sat: 'seat-first-satellite-v1',
    };
    const deps = {
      gameServer: {
        playerHudTable: (tableId: string) => ({
          variant: 'nlh',
          tournament: contracts[tableId] !== null,
          tournamentRow: contracts[tableId] ? { format_contract: contracts[tableId] } : null,
          seatedUserIds: seated,
          handCount: 4,
        }),
      },
      formats: {
        observedProfile: observedPacketFixture(320, 1_800_000_500_000, profile),
        noteEntitledViewer: vi.fn(),
        warm: vi.fn(),
        formatSeatStats: (u: string, _f: string, format: string, size?: '3h' | 'hu') =>
          playerHudFormatCountRows(
            allFormatRows(u, format === 'spin' ? 'spin' : 'tournament'),
            size
          ),
        versusStats: (viewer: string, opponent: string) =>
          playerHudVersusCountRows(allVersusRows(viewer, opponent)),
      },
      sleep: async () => undefined,
      store: { warm: vi.fn(), profile: (u: string) => profile(u), familyPriors: () => ({}) },
      entitlement: {
        viewer: async () => ({ known: true, vip: false, lapsed: false }),
        access: async () => ({ access: 'trial' as const, trialHandsLeft: 9 }),
        noteServed: () => undefined,
      },
      rollout: () => 2 as const,
      betaList: { has: async () => false },
      rateLimit: () => true,
      now: () => 1_800_000_500_000,
    };
    const packets: unknown[] = [];
    const asked: (readonly [typeof handlePlayerHudTable, object])[] = [];
    for (const tableId of Object.keys(contracts))
      asked.push(
        [handlePlayerHudTable, { tableId }],
        [handlePlayerHudPlayer, { tableId, userId: 'p1' }],
        [handlePlayerHudMe, { tableId }]
      );
    for (const format of ['cash', 'tournament', 'sng', 'spin', 'satellite'])
      asked.push([handlePlayerHudMe, { format, family: 'plo5' }]);
    for (const [handler, body] of asked) {
      vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
      const { res, captured } = mockRes();
      await handler(mockReq(), res, deps);
      expect(captured.statusCode).toBe(200);
      packets.push(JSON.parse(captured.body ?? 'null'));
    }
    const keys = new Set<string>();
    const texts = new Set<string>();
    const walk = (x: unknown): void => {
      if (Array.isArray(x)) return x.forEach(walk);
      if (x && typeof x === 'object')
        for (const [k, v] of Object.entries(x)) {
          // a seats map is keyed by user id, which is data and not a field name
          if (!seated.includes(k)) keys.add(k);
          walk(v);
        }
      else if (typeof x === 'string') texts.add(x);
    };
    packets.forEach(walk);
    expect(keys.size).toBeGreaterThan(10);
    expect(Object.keys((packets[0] as { seats: object }).seats).sort()).toEqual(['p1', 'p2']);
    // the new groups and the fourth tournament plate statistic were really served, so they were really scanned
    const served = JSON.stringify(packets);
    for (const needed of [
      '"shortStack"',
      '"versusYou"',
      '"shove"',
      '"shoveUnder10"',
      '"foldBbToRaise40Plus"',
      '"vsHands"',
      '"vsShowdownLost"',
      '"mid"',
    ])
      expect(served, needed).toContain(needed);
    for (const text of [...keys, ...texts])
      for (const w of words(text)) expect(FORBIDDEN_WORDS.has(w), `"${text}"`).toBe(false);
    expect(/horse/i.test(JSON.stringify(packets))).toBe(false);
  });

  it('no display statistic id or label names one', () => {
    for (const s of PLAYER_HUD_STAT_SPECS)
      for (const text of [s.id, s.label, s.title])
        for (const w of words(text)) expect(FORBIDDEN_WORDS.has(w), text).toBe(false);
    // the adapter's groups, with every row the format and versus profiles can print
    const short = buildPlayerHudShortStackGroup(playerHudFormatCountRows(allFormatRows('x')))!;
    const versus = buildPlayerHudVersusGroup(
      playerHudVersusCountRows(allVersusRows('v', 'x')),
      {}
    )!;
    expect(short.stats).toHaveLength(4 * 6);
    expect(versus.stats).toHaveLength(7);
    for (const g of [short, versus])
      for (const text of [g.id, g.label, ...g.stats.flatMap((s) => [s.id, s.label])])
        for (const w of words(text)) expect(FORBIDDEN_WORDS.has(w), text).toBe(false);
  });
});
