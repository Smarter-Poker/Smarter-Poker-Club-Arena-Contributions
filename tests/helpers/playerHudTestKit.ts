/**
 * Shared stand-ins for the Smarter HUD tests: a made-up table packet, a made-up in-depth packet and a
 * transport that answers them. Nothing here reaches a service.
 */
import {
  __resetPlayerHudForTests,
  type PlayerHudDeps,
} from '../../src/services/playerHud/PlayerHudService';
import type {
  PlayerHudAccess,
  PlayerHudPlayerPacket,
  PlayerHudStat,
  PlayerHudTablePacket,
} from '../../src/services/playerHud/playerHudTypes';

export const TABLE_ID = '00000000-0000-4000-8000-0000000000aa';
export const VIEWER_ID = 'viewer-1';
export const OPPONENT_ID = 'opponent-1';

const stat = (id: string, label: string, pct: number, n: number, tone: PlayerHudStat['tone']) => ({
  id,
  label,
  pct,
  n,
  tone,
  trend: null,
});

export function tablePacket(
  access: PlayerHudAccess,
  trialHandsLeft?: number
): PlayerHudTablePacket {
  return {
    v: 1,
    opponentSampleScope: 'shared_dealt_hands',
    viewerId: VIEWER_ID,
    tableId: TABLE_ID,
    family: 'nlh',
    format: 'cash',
    access,
    ...(trialHandsLeft === undefined ? {} : { trialHandsLeft }),
    seats:
      access === 'locked'
        ? {}
        : {
            [OPPONENT_ID]: {
              hands: 1284,
              confidence: 3,
              plate: [
                stat('vpip', 'VPIP', 32.1, 1284, 'high'),
                stat('pfr', 'PFR', 9.4, 1284, 'low'),
                stat('threeBet', '3-Bet', 6.5, 400, 'mid'),
                stat('af', 'Agg', 41, 700, 'mid'),
              ],
            },
          },
  };
}

export function playerPacket(access: PlayerHudAccess = 'vip'): PlayerHudPlayerPacket {
  return {
    v: 1,
    opponentSampleScope: 'shared_dealt_hands',
    viewerId: VIEWER_ID,
    userId: OPPONENT_ID,
    family: 'nlh',
    format: 'cash',
    access,
    hands: 1284,
    confidence: 3,
    groups: [
      { id: 'preflop', label: 'Preflop', stats: [stat('vpip', 'VPIP', 32.1, 1284, 'high')] },
      {
        id: 'position',
        label: 'Position',
        stats: [stat('vpipButton', 'Button VPIP', 48, 200, 'mid')],
      },
      {
        id: 'postflop',
        label: 'Postflop',
        stats: [stat('cbetFlop', 'Flop C-Bet', 61.5, 150, 'mid')],
      },
      {
        id: 'showdown',
        label: 'Showdown',
        stats: [stat('wtsd', 'Went To Showdown', 27.3, 300, 'mid')],
      },
    ],
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export interface StandInEngine {
  calls: { path: string; body: Record<string, unknown> }[];
  deps: PlayerHudDeps;
}

/** `answer` null stands for the engine with the option off: every HUD route answers 404. */
export function standInEngine(
  answer: PlayerHudAccess | null,
  options: { trialHandsLeft?: number; playerAccess?: PlayerHudAccess; viewerId?: string } = {}
): StandInEngine {
  const calls: StandInEngine['calls'] = [];
  const deps: PlayerHudDeps = {
    getToken: async () => 'test-token',
    baseUrl: 'https://engine.test',
    fetchImpl: async (input, init) => {
      const path = new URL(String(input)).pathname;
      calls.push({ path, body: JSON.parse(String(init?.body ?? '{}')) });
      if (answer === null) return json({ error: 'Not Found' }, 404);
      if (path === '/hud/table')
        return json({
          ...tablePacket(answer, options.trialHandsLeft),
          viewerId: options.viewerId ?? VIEWER_ID,
        });
      if (path === '/hud/player')
        return json({
          ...playerPacket(options.playerAccess ?? 'vip'),
          viewerId: options.viewerId ?? VIEWER_ID,
        });
      if (path === '/hud/me') return json({ ...playerPacket('vip'), userId: VIEWER_ID });
      return json({ error: 'Not Found' }, 404);
    },
  };
  __resetPlayerHudForTests(deps);
  return { calls, deps };
}
