/**
 * Test support for holdemFacingBetIsPlannedOnOwnEvidence (PLO lead-16 holdem-honest-v2, 2026-12-08): heads-up NLH cash
 * turn/river facing-bet and facing-raise spots and a lifetime HUD packet of an honest and of a loose bettor. Read by its
 * laws only (never by a decision).
 */
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';

export const T0 = Date.UTC(2026, 11, 8, 18, 0, 0);
const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
export const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1] as string] as CardSuit });
  return out;
};
export const HONEST = '10000000-0000-4000-8000-00000honest01';
export const LOOSE = '10000000-0000-4000-8000-000000loose01';

/**
 * Lifetime HUD of an honest bettor (bets rarely, wins at showdown, shows strong) and of a loose one. The packet and
 * profile versions are passed in by the law (only the HUD's consumer and the worker install import the HUD modules:
 * TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts).
 */
export function ownEvidenceHudPacket<V extends number, P extends number>(v: V, pv: P) {
  return {
    v,
    pv,
    family: 'nlh' as const,
    pri: {},
    opp: {
      [HONEST]: {
        hands: 600,
        lc: {},
        eff: {
          'sd.wsd': [80, 58] as [number, number],
          't.stab.hu': [90, 14] as [number, number],
          't.lead.hu': [40, 5] as [number, number],
          'r.stab.hu': [70, 12] as [number, number],
          'r.lead.hu': [40, 5] as [number, number],
          'sd.strong.t': [40, 22] as [number, number],
          'sd.strong.r': [40, 24] as [number, number],
          't.rBet.hu': [40, 2] as [number, number],
          'r.rBet.hu': [40, 2] as [number, number],
        },
        rc: {},
      },
      [LOOSE]: {
        hands: 600,
        lc: {},
        eff: {
          'sd.wsd': [80, 30] as [number, number],
          't.stab.hu': [90, 70] as [number, number],
          't.lead.hu': [40, 30] as [number, number],
          'r.stab.hu': [70, 50] as [number, number],
          'r.lead.hu': [40, 28] as [number, number],
          'sd.strong.t': [40, 5] as [number, number],
          'sd.strong.r': [40, 5] as [number, number],
          't.rBet.hu': [40, 14] as [number, number],
          'r.rBet.hu': [40, 12] as [number, number],
          't.fRaise': [30, 24] as [number, number],
          'r.fRaise': [30, 24] as [number, number],
        },
        rc: {},
      },
    },
  };
}

export type Spot = { hero: SeatPlayer; gs: HorseGameStateV2 };
function seat(seat: number, userId: string, hole: Card[], stack: number, bet: number): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `p${seat}`,
    stack,
    bet,
    totalInvested: 20 + bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: seat === 1,
  } as never as SeatPlayer;
}
type Act = {
  stage: string;
  seat: number;
  userId: string;
  action: string;
  amount: number;
  timestamp: number;
};
/**
 * A heads-up cash spot facing `villainId`'s first bet of the `street` (or his raise of the Horse's bet), the flop on
 * line `line` (x checked through, b he bet and was called, c the Horse bet and was called).
 */
export function ownEvidenceSpot(o: {
  villainId: string;
  hole: string;
  board: string;
  street: 'turn' | 'river';
  line: 'x' | 'b' | 'c';
  raise?: boolean;
  depth?: number;
  bet?: number;
}): Spot {
  const v = o.villainId;
  const bb = 2;
  const depth = (o.depth ?? 100) * bb;
  const flopBet = o.line === 'x' ? 0 : 6;
  let pot = 13 + 2 * flopBet;
  const h: Act[] = [];
  const at = (k: number) => T0 - 60_000 + k * 1_000;
  let k = 0;
  const add = (stage: string, s: number, action: string, amount: number) =>
    h.push({ stage, seat: s, userId: s === 1 ? 'hero-oe' : v, action, amount, timestamp: at(k++) });
  add('preflop', 2, 'raise', 6);
  add('preflop', 1, 'call', 6);
  if (o.line === 'x') {
    add('flop', 1, 'check', 0);
    add('flop', 2, 'check', 0);
  } else if (o.line === 'b') {
    add('flop', 1, 'check', 0);
    add('flop', 2, 'bet', flopBet);
    add('flop', 1, 'call', flopBet);
  } else {
    add('flop', 1, 'bet', flopBet);
    add('flop', 2, 'call', flopBet);
  }
  const streets = o.street === 'river' ? ['turn', 'river'] : ['turn'];
  let heroBet = 0;
  let villainBet = 0;
  for (const st of streets) {
    const last = st === o.street;
    if (!last) {
      add(st, 1, 'check', 0);
      add(st, 2, 'check', 0);
      continue;
    }
    const b = o.bet ?? Math.round(pot * 0.6);
    if (o.raise) {
      add(st, 1, 'bet', b);
      add(st, 2, 'raise', 3 * b);
      heroBet = b;
      villainBet = 3 * b;
    } else {
      add(st, 1, 'check', 0);
      add(st, 2, 'bet', b);
      villainBet = b;
    }
  }
  pot += heroBet + villainBet;
  const committed = 6 + flopBet;
  const hero = seat(1, 'hero-oe', cards(o.hole), depth - committed - heroBet, heroBet);
  const villain = seat(2, v, [], depth - committed - villainBet, villainBet);
  const board = cards(o.board);
  return {
    hero,
    gs: {
      players: [hero, villain],
      communityCards: o.street === 'river' ? board.slice(0, 5) : board.slice(0, 4),
      pot,
      currentBet: villainBet,
      minRaise: villainBet,
      stage: o.street,
      gameVariant: 'nlh',
      bigBlind: bb,
      smallBlind: 1,
      dealerSeat: 2,
      actionHistory: h,
      gameMode: 'cash',
      format: 'cash',
    } as never as HorseGameStateV2,
  };
}

/** The worst nodes: turn facing bets on all three flop lines and raises, flush boards and dry, 100-250 bb. */
export function ownEvidenceWorstSpots(): Spot[] {
  const boards = [
    'Kh9h4c2h7s',
    'Qd8d3s2c5h',
    'Ts7s6d2s9c',
    'AcJh5h3d8c',
    'KsQc7c4c2d',
    '9d8c5s3h2h',
  ];
  const holes = ['Ah5d', 'Jc9c', '8s8d', 'QhTh', '6c6s', 'Kd3d', 'AdQs'];
  const out: Spot[] = [];
  let i = 0;
  for (const board of boards)
    for (const hole of holes) {
      const used = new Set([...(board.match(/../g) ?? []), ...(hole.match(/../g) ?? [])]);
      if (used.size !== 7) continue;
      const v = i % 2 === 0 ? HONEST : LOOSE;
      const line = (['x', 'b', 'c'] as const)[i % 3] as 'x' | 'b' | 'c';
      out.push(
        ownEvidenceSpot({
          villainId: v,
          hole,
          board,
          street: i % 5 === 4 ? 'river' : 'turn',
          line,
          raise: i % 7 === 3,
          depth: 100 + (i % 4) * 50,
        })
      );
      i++;
    }
  return out;
}
