/**
 * LAW: THE SMARTER HUD IS FOR SEATED PLAYERS ONLY (lane ENGINE-GAMES, 2026-12-03).
 *
 * Owner, December 3, 2026: "AUDIENCE NEVER GETS TO SEE THAT STATS, ITS FOR INGAME USE ONLY."
 *
 * /hud/table and /hud/player send another player's statistics only to a caller who HOLDS A SEAT at that table
 * (services/playerHud/PlayerHudSeated.ts). Refused: an observer, a player seated at another table, a waiting-list
 * player, a busted tournament player not yet stood up, a tournament player moved to another table, a beta-listed
 * player who is not seated (at every rollout stage). Served: a seated player, sitting out or not, and an all-in
 * tournament player in the hand being dealt. A refused caller learns nothing about the table (not its game, not
 * whether its HUD is off). The seat-holder list comes from the engine's memory, never from the client.
 */
import { observedPacketFixture } from './_playerHudObservedFixture.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mockReq, mockRes } from '../../handlers/_testHelpers.js';

vi.mock('../../http/auth.js', () => ({ authenticateRequest: vi.fn() }));
vi.mock('../../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));

import { authenticateRequest } from '../../http/auth.js';
import { readBody } from '../../http/body.js';
import {
  createPlayerHudRateLimiter,
  handlePlayerHudPlayer,
  handlePlayerHudTable,
  type PlayerHudDeps,
} from '../../handlers/playerHud.js';
import { emptyHudProfile } from '../../engine/opponentHud/OpponentHudProfile.js';
import { SERVER_SRC } from './_playerHudSourceScan.js';
import { PLAYER_HUD_NOT_SEATED, playerHudCallerIsSeated } from './PlayerHudSeated.js';
import { PLAYER_HUD_OFF_REFUSAL } from './PlayerHudTableSwitch.js';
import type { PlayerHudTableRecord } from './PlayerHudTable.js';
import type { PlayerHudRollout } from './PlayerHudRollout.js';

const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const WATCHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ELSEWHERE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const BETA = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const NOW = 1_800_000_000_000;

function deps(table: PlayerHudTableRecord, rollout: PlayerHudRollout = 2, hudOff = false) {
  const asked: string[] = [];
  const d: PlayerHudDeps = {
    gameServer: {
      playerHudTable: (id) =>
        id === 't1' ? table : id === 't2' ? { ...table, seatedUserIds: [ELSEWHERE, P1] } : null,
    },
    store: {
      warm: () => undefined,
      profile: (u, f) => {
        const p = emptyHudProfile(u, f);
        p.hands = 300;
        p.recAt = NOW;
        p.life = { 'pf.vpip': [300, 90], 'pf.pfr': [300, 60] };
        return p;
      },
      familyPriors: () => ({}),
    },
    entitlement: {
      viewer: async () => ({ known: true, vip: true, lapsed: false }),
      access: async (u) => {
        asked.push(u);
        return { access: 'vip' } as never;
      },
      noteServed: () => undefined,
    },
    formats: {
      observedProfile: observedPacketFixture(300, NOW, (u) => emptyHudProfile(u, 'nlh')),
      noteEntitledViewer: () => undefined,
      warm: () => undefined,
      formatSeatStats: () => null,
      formatHands: () => null,
      versusStats: () => null,
    },
    tableSwitch: { hudOff: async () => hudOff },
    rollout: () => rollout,
    betaList: { has: async (u) => u === BETA },
    noteBetaServed: () => undefined,
    rateLimit: createPlayerHudRateLimiter(() => NOW),
    now: () => NOW,
  };
  return { d, asked };
}

async function ask(
  handler: typeof handlePlayerHudTable,
  d: PlayerHudDeps,
  body: unknown,
  user: string
) {
  vi.mocked(authenticateRequest).mockResolvedValue({ userId: user } as never);
  vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
  const { res, captured } = mockRes();
  await handler(mockReq(), res, d);
  return { status: captured.statusCode, json: JSON.parse(captured.body ?? 'null') };
}

const cash = (seated: string[]): PlayerHudTableRecord => ({
  variant: 'nlh',
  tournament: false,
  tournamentRow: null,
  seatedUserIds: seated,
  handCount: 5,
  hudSwitchKey: 't1',
});

describe('LAW: the Smarter HUD is for seated players only', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a seated player is served; an observer and a player at another table are refused on both routes', async () => {
    const { d, asked } = deps(cash([ME, P1]));
    const seated = await ask(handlePlayerHudTable, d, { tableId: 't1' }, ME);
    expect(seated.status).toBe(200);
    expect(Object.keys(seated.json.seats)).toEqual([P1]);
    for (const outsider of [WATCHER, ELSEWHERE]) {
      for (const [handler, body] of [
        [handlePlayerHudTable, { tableId: 't1' }],
        [handlePlayerHudPlayer, { tableId: 't1', userId: P1 }],
      ] as const) {
        const r = await ask(handler, d, body, outsider);
        expect(r).toEqual({ status: 403, json: { success: false, error: PLAYER_HUD_NOT_SEATED } });
      }
    }
    // the refused callers were never even asked about entitlement
    expect(asked).toEqual([ME]);
  });

  it('a waiting-list player, a busted and a moved tournament player are not in the seat-holder list: refused', async () => {
    // the engine's list leaves them out (see the engine case below); the handler answers from it alone
    const { d } = deps({ ...cash([ME, P1]), tournament: true });
    for (const who of [WATCHER, ELSEWHERE])
      expect((await ask(handlePlayerHudTable, d, { tableId: 't1' }, who)).status).toBe(403);
  });

  it('a beta-listed player who is not seated is refused at rollout 1 and at rollout 2', async () => {
    for (const rollout of [1, 2] as const) {
      const { d } = deps(cash([ME, P1]), rollout);
      const r = await ask(handlePlayerHudTable, d, { tableId: 't1' }, BETA);
      expect(r.status).toBe(403);
      expect(r.json.error).toBe(PLAYER_HUD_NOT_SEATED);
    }
    // seated, the same listed player is served at rollout 1
    const { d } = deps(cash([BETA, P1]), 1);
    expect((await ask(handlePlayerHudTable, d, { tableId: 't1' }, BETA)).status).toBe(200);
  });

  it('a refused caller learns nothing about the table: not its game and not its HUD switch', async () => {
    const off = deps({ ...cash([ME, P1]) }, 2, true);
    expect((await ask(handlePlayerHudTable, off.d, { tableId: 't1' }, WATCHER)).json.error).toBe(
      PLAYER_HUD_NOT_SEATED
    );
    expect((await ask(handlePlayerHudTable, off.d, { tableId: 't1' }, ME)).json.error).toBe(
      PLAYER_HUD_OFF_REFUSAL
    );
    const unknown = deps({ ...cash([ME, P1]), variant: 'razz' });
    expect((await ask(handlePlayerHudTable, unknown.d, { tableId: 't1' }, WATCHER)).status).toBe(
      403
    );
  });

  it('the rule reads only the engine list: a body naming a seat or a user changes nothing', async () => {
    const { d } = deps(cash([ME, P1]));
    const r = await ask(
      handlePlayerHudTable,
      d,
      { tableId: 't1', seat: 1, userId: ME, seated: true },
      WATCHER
    );
    expect(r.status).toBe(403);
    expect(playerHudCallerIsSeated({ seatedUserIds: [ME] }, '')).toBe(false);
  });

  describe('the engine list (ServerTableEngineBase.playerHudSeatHolderIds)', () => {
    let holders: (self: unknown) => string[];
    let isAnon: (self: unknown) => boolean;
    beforeAll(async () => {
      const { ServerTableEngineBase } = await import('../../engine/ServerTableEngineBase.js');
      const proto = ServerTableEngineBase.prototype as unknown as {
        playerHudSeatHolderIds(): string[];
        playerHudIsAnonymous(): boolean;
      };
      holders = (self) => proto.playerHudSeatHolderIds.call(self);
      isAnon = (self) => proto.playerHudIsAnonymous.call(self);
    }, 120_000);

    const seat = (user_id: string, stack: number, extra: object = {}) => ({
      user_id,
      stack,
      ...extra,
    });

    it('a cash table: every chair, sitting out and broke-awaiting-rebuy included', () => {
      expect(
        holders({
          isTournamentTable: () => false,
          handController: null,
          seatedPlayers: [seat(ME, 100), seat(P1, 0), seat(WATCHER, 50, { is_sitting_out: true })],
        })
      ).toEqual([ME, P1, WATCHER]);
    });

    it('a tournament table: a chair with no chips outside the hand is busted; all-in inside the hand holds it', () => {
      const between = {
        isTournamentTable: () => true,
        handController: null,
        seatedPlayers: [seat(ME, 1500), seat(P1, 0), seat(WATCHER, 900, { is_sitting_out: true })],
      };
      expect(holders(between)).toEqual([ME, WATCHER]);
      const inHand = {
        ...between,
        handController: { getState: () => ({ players: [{ user_id: ME }, { user_id: P1 }] }) },
      };
      expect(holders(inHand)).toEqual([ME, P1, WATCHER]);
    });

    it('anonymous flag: playerHudIsAnonymous reads tableInfo.is_anonymous === true strictly', () => {
      expect(isAnon({ tableInfo: { is_anonymous: true } })).toBe(true);
      expect(isAnon({ tableInfo: { is_anonymous: false } })).toBe(false);
      expect(isAnon({ tableInfo: {} })).toBe(false);
      expect(isAnon({ tableInfo: null })).toBe(false);
    });
  });

  it('anonymous cash and Lightning tables never deanonymize seats: 403 HUD Is Off At This Table before entitlement', async () => {
    const { GameServer } = await import('../../GameServer.js');
    const { LightningHandHost } = await import('../../lightning/LightningHandHost.js');
    const hostProto = Object.getOwnPropertyDescriptor(LightningHandHost.prototype, 'isAnonymous');
    expect(hostProto?.get?.call({ rules: { is_anonymous: true } })).toBe(true);
    expect(hostProto?.get?.call({ rules: { is_anonymous: false } })).toBe(false);
    expect(hostProto?.get?.call({ rules: null })).toBe(false);

    const gs = Object.create(GameServer.prototype) as {
      tableEngines: Map<string, unknown>;
      tournamentEngines: Map<string, unknown>;
      lightningRooms: { hostForRoom(id: string): unknown };
      playerHudTable(id: string): PlayerHudTableRecord | null;
    };
    gs.tournamentEngines = new Map();
    gs.tableEngines = new Map([
      [
        'anon-cash',
        {
          getTournamentId: () => null,
          horseLedgerVariant: () => 'nlh',
          isTournament: () => false,
          playerHudSeatHolderIds: () => [ME, P1],
          getHandCount: () => 4,
          playerHudCashGameId: () => 'cg-anon',
          playerHudTournamentId: () => null,
          playerHudIsAnonymous: () => true,
        },
      ],
    ]);
    gs.lightningRooms = {
      hostForRoom: (id) =>
        id === 'anon-lightning'
          ? {
              handVariant: 'plo4',
              currentHandId: 'lh-99',
              participantIds: () => [ME, P1],
              clusterId: 'cg-lightning-anon',
              isAnonymous: true,
              rules: { is_anonymous: true },
            }
          : undefined,
    };

    const cashRec = gs.playerHudTable('anon-cash');
    const lightningRec = gs.playerHudTable('anon-lightning');
    expect(cashRec?.anonymous).toBe(true);
    expect(lightningRec?.anonymous).toBe(true);

    for (const rec of [cashRec!, lightningRec!]) {
      const { d, asked } = deps(rec, 2, false);
      // Unseated caller still learns nothing about the table
      expect((await ask(handlePlayerHudTable, d, { tableId: 't1' }, WATCHER)).json.error).toBe(
        PLAYER_HUD_NOT_SEATED
      );
      // Seated caller is refused before entitlement or trial spend on both /hud/table and /hud/player
      const tRes = await ask(handlePlayerHudTable, d, { tableId: 't1' }, ME);
      const pRes = await ask(handlePlayerHudPlayer, d, { tableId: 't1', userId: P1 }, ME);
      expect(tRes).toEqual({
        status: 403,
        json: { success: false, error: PLAYER_HUD_OFF_REFUSAL },
      });
      expect(pRes).toEqual({
        status: 403,
        json: { success: false, error: PLAYER_HUD_OFF_REFUSAL },
      });
      expect(asked).toEqual([]);
    }
  }, 120_000);

  it('the engine hands the HUD its seat-holder list, and both routes check it before anything else', () => {
    const gs = readFileSync(join(SERVER_SRC, 'GameServer.ts'), 'utf8');
    const body = gs.slice(
      gs.indexOf('playerHudTable(tableId: string)'),
      gs.indexOf('playerHudTournamentRow(')
    );
    expect(body).toContain('seatedUserIds: engine.playerHudSeatHolderIds()');
    expect(body).not.toContain('seatedRoster()');
    const handler = readFileSync(join(SERVER_SRC, 'handlers', 'playerHud.ts'), 'utf8');
    const seated = handler.slice(handler.indexOf('function seatedTable('));
    const check = seated.indexOf('playerHudCallerIsSeated(record, admitted.viewer)');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(seated.indexOf('playerHudFamilyForVariant('));
    for (const route of ['handlePlayerHudTable', 'handlePlayerHudPlayer']) {
      const fn = handler.slice(handler.indexOf(`export async function ${route}(`));
      const at = fn.indexOf('seatedTable(res, deps, admitted)');
      expect(at, route).toBeGreaterThan(0);
      expect(at, route).toBeLessThan(fn.indexOf('deps.entitlement.access('));
      expect(at, route).toBeLessThan(fn.indexOf('switchedOff('));
    }
  });
});
