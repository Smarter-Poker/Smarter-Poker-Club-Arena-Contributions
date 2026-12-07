/**
 * Smarter HUD render-harness fixtures: nine opponents of varied styles with made-up names and made-up
 * numbers. No real player, no real count. Shapes are the contract's (src/services/playerHud/playerHudTypes.ts).
 */
import type {
  PlayerHudAccess,
  PlayerHudFormat,
  PlayerHudGroup,
  PlayerHudPlayerPacket,
  PlayerHudSeat,
  PlayerHudStat,
  PlayerHudTablePacket,
} from '../../../src/services/playerHud/playerHudTypes';

export const FIXTURE_TABLE_ID = '00000000-0000-4000-8000-0000000000aa';
export const FIXTURE_VIEWER_ID = 'viewer';
export const FIXTURE_NAMES = [
  'You',
  'RiverFox',
  'AceHigh',
  'NightOwl',
  'BlueChip',
  'Maverick',
  'SilverJack',
  'LuckyDraw',
  'StoneCold',
] as const;

type Row = [vpip: number, pfr: number, threeBet: number, agg: number, hands: number];

/**
 * One of each kind, with numbers that hang together the way real ones do: the gap between VPIP and PFR
 * is what makes a player passive, a long sample sits where the player really plays, and a seat with a
 * handful of hands sits close to the field (the engine shrinks a thin sample toward the typical rate, so
 * seven hands never print as an extreme).
 */
const STYLES: Row[] = [
  [24.1, 18.3, 7.2, 38.5, 5210], // the viewer: a regular
  [14.2, 11.8, 4.1, 44.0, 18764], // RiverFox: tight and aggressive
  [41.6, 9.4, 2.3, 21.7, 912], // AceHigh: loose and passive
  [27.9, 22.5, 11.6, 52.3, 126480], // NightOwl: loose and aggressive, a very long sample
  [58.3, 31.0, 14.8, 61.9, 3377], // BlueChip: plays most hands
  [23.2, 16.9, 6.4, 36.8, 46], // Maverick: 46 hands, still near the field
  [33.4, 12.2, 3.9, 27.4, 24031], // SilverJack: loose, calls more than raises
  [22.0, 19.4, 9.3, 47.8, 1284], // LuckyDraw: tight and aggressive
  [24.6, 17.8, 6.9, 37.6, 7], // StoneCold: 7 hands, the field's own numbers
];

/** The field's middle for each statistic, and how far from it reads as low or high. */
const FIELD: Record<string, [mid: number, spread: number]> = {
  vpip: [25, 6],
  pfr: [18, 5],
  threeBet: [7, 2.5],
  af: [38, 8],
  foldTo3Bet: [55, 9],
  fourBet: [2.4, 1.2],
  open: [16, 5],
  limp: [5, 3.5],
  coldCall: [7, 3.5],
  vpipBTN: [42, 10],
  vpipBB: [30, 9],
  cbetFlop: [58, 9],
  barrelTurn: [46, 9],
  barrelRiver: [38, 9],
  foldToCbetFlop: [46, 8],
  callCbetFlop: [42, 8],
  raiseCbetFlop: [11, 4],
  wtsd: [27, 3.5],
  wsd: [51, 3.5],
  vsThreeBet: [7, 2.5],
  vsFoldTo3Bet: [55, 9],
  vsCbet: [58, 9],
  vsFoldToCbet: [46, 8],
};

const clamp = (value: number) => Math.round(Math.min(96, Math.max(0.4, value)) * 10) / 10;

/** A statistic as the engine sends it. The label is the engine's; the client prints its own wording. */
const stat = (
  id: string,
  label: string,
  pct: number | null,
  n: number,
  trend: PlayerHudStat['trend'] = null
): PlayerHudStat => {
  const field = FIELD[id];
  const value = pct === null ? null : clamp(pct);
  return {
    id,
    label,
    pct: value,
    n: Math.round(n),
    tone:
      value === null || !field
        ? null
        : value < field[0] - field[1]
          ? 'low'
          : value > field[0] + field[1]
            ? 'high'
            : 'mid',
    trend,
    mid: field ? field[0] : null,
  };
};

const confidence = (hands: number): 0 | 1 | 2 | 3 =>
  hands <= 0 ? 0 : hands < 100 ? 1 : hands < 1000 ? 2 : 3;

export function fixtureSeat(index: number, format: PlayerHudFormat = 'cash'): PlayerHudSeat {
  const [vpip, pfr, threeBet, agg, hands] = STYLES[index % STYLES.length];
  return {
    hands,
    confidence: confidence(hands),
    plate: [
      stat('vpip', 'VPIP', vpip, hands),
      stat('pfr', 'PFR', pfr, hands),
      stat('threeBet', '3-Bet', threeBet, hands * 0.3),
      format === 'cash'
        ? stat('af', 'Agg', agg, hands * 0.6)
        : stat('shove', 'Shove', hands < 100 ? null : pfr * 0.35, hands * 0.08),
    ],
  };
}

/**
 * A statistic the seat box asks for that the default plate does not carry (cbetFlop, wtsd, ...): the field's
 * middle pushed up or down by the seat's style, so the box shows every tone.
 */
export function fixtureExtraStat(id: string, index: number): PlayerHudStat {
  const hands = STYLES[index % STYLES.length][4];
  const field = FIELD[id];
  const swing = [0, 2.2, -1.6, 1.1, -2.4, 0.4][index % 6];
  const pct = field ? field[0] + swing * field[1] : 30;
  return stat(id, id.toUpperCase(), hands < 30 ? null : pct, hands * 0.4);
}

export function fixtureTablePacket(
  access: PlayerHudAccess,
  seatCount: number,
  trialHandsLeft?: number,
  format: PlayerHudFormat = 'cash'
): PlayerHudTablePacket {
  const seats: Record<string, PlayerHudSeat> = {};
  if (access !== 'locked') {
    for (let i = 1; i <= seatCount; i++) seats[`p${i}`] = fixtureSeat(i, format);
  }
  return {
    v: 1,
    tableId: FIXTURE_TABLE_ID,
    family: 'nlh',
    format,
    access,
    ...(access === 'trial' ? { trialHandsLeft: trialHandsLeft ?? 12 } : {}),
    seats,
  };
}

export function fixturePlayerPacket(
  index: number,
  userId: string,
  format: PlayerHudFormat = 'cash'
): PlayerHudPlayerPacket {
  const [vpip, pfr, threeBet, agg, hands] = STYLES[index % STYLES.length];
  const k = hands;
  const passive = vpip - pfr;
  const together = Math.round(Math.min(k, 640) * 0.55);
  const groups: PlayerHudGroup[] = [
    {
      id: 'preflop',
      label: 'Preflop',
      stats: [
        stat('vpip', 'VPIP', vpip, k, index === 1 ? 'up' : null),
        stat('pfr', 'PFR', pfr, k),
        stat('threeBet', '3-Bet', threeBet, k * 0.3),
        stat('foldTo3Bet', 'F3B', 68 - threeBet * 1.8, k * 0.06),
        stat('fourBet', '4-Bet', threeBet * 0.32, k * 0.04),
        stat('open', 'Open', pfr * 0.88, k * 0.45),
        stat('limp', 'Limp', passive * 0.42 - 1.2, k * 0.45, index === 2 ? 'up' : null),
        stat('coldCall', 'CC', 2.5 + passive * 0.38, k * 0.25),
      ],
    },
    {
      id: 'position',
      label: 'Position',
      stats: [
        stat('vpipBTN', 'VPIP Button', vpip * 1.62, k / 6),
        stat('vpipBB', 'VPIP Big Blind', vpip * 1.18, k / 6),
      ],
    },
    {
      id: 'postflop',
      label: 'Postflop',
      stats: [
        stat('cbetFlop', 'CBet', 34 + agg * 0.62, k * 0.12),
        stat('barrelTurn', 'Turn', 20 + agg * 0.66, k * 0.06),
        stat('barrelRiver', 'River', 12 + agg * 0.66, k * 0.03),
        stat('foldToCbetFlop', 'FCB', 64 - vpip * 0.72, k * 0.1),
        stat('callCbetFlop', 'CCB', 24 + vpip * 0.7, k * 0.1),
        stat('raiseCbetFlop', 'RCB', 1 + agg * 0.26, k * 0.1),
        stat('af', 'Agg', agg, k * 0.6),
      ],
    },
    {
      id: 'showdown',
      label: 'Showdown',
      stats: [
        stat('wtsd', 'WTSD', 22 + passive * 0.32, k * 0.22),
        // The engine's own short label for this one carried a dollar sign; the client never prints it.
        stat('wsd', 'W$SD', 55.5 - passive * 0.3, k * 0.06),
      ],
    },
  ];
  if (format !== 'cash' && k >= 100) {
    groups.splice(1, 0, {
      id: 'shortStack',
      label: 'Short Stack',
      stats: [
        { ...stat('shove', 'Open Shove', pfr * 0.35, k * 0.08), tone: null, mid: null },
        { ...stat('callShove', 'Call Shove', 8 + passive * 0.4, k * 0.05), tone: null, mid: null },
        {
          ...stat('restealShove', 'Resteal Shove', threeBet * 0.9, k * 0.04),
          tone: null,
          mid: null,
        },
        {
          ...stat('foldBbToRaise', 'Fold BB To Raise', 66 - vpip * 0.6, k * 0.07),
          tone: null,
          mid: null,
        },
      ],
    });
  }
  if (userId !== FIXTURE_VIEWER_ID && together >= 20) {
    groups.push({
      id: 'versusYou',
      label: 'Versus You',
      stats: [
        { id: 'vsHands', label: 'Hands Together', pct: null, n: together, tone: null, trend: null },
        stat('vsThreeBet', '3-Bet Your Open', threeBet * 1.15, together * 0.09),
        stat('vsFoldTo3Bet', 'Fold To Your 3-Bet', 66 - threeBet * 1.6, together * 0.03),
        stat('vsCbet', 'C-Bet Into You', 32 + agg * 0.62, together * 0.05),
        stat('vsFoldToCbet', 'Fold To Your C-Bet', 62 - vpip * 0.7, together * 0.05),
      ],
    });
  }
  return {
    v: 1,
    userId,
    family: 'nlh',
    format,
    access: 'vip',
    hands,
    confidence: confidence(hands),
    groups,
  };
}

export const FIXTURE_NOTE = {
  notes: 'Calls Wide From The Blinds. Folded The River To A Big Bet Twice.',
  color_label: 'orange',
  tags: ['Loose', 'Station'],
};
