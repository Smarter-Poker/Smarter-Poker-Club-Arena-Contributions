/**
 * Hand-built public hand rows for the player-HUD tests (lane FORMAT-VERSUS). A tiny table simulator: give the
 * starting stacks and the actions and it writes the hand_history row the engine would have written, with each
 * voluntary action's public node (pot, price, the actor's chips behind and chips wagered this street) computed from
 * the actions before it. Amounts follow the engine's record: a call is an increment; a bet, raise or all-in is the
 * street total. Test support only; nothing in the engine imports it.
 */
export const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const H = (n: number): string => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const T = (n: number): string => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const T0 = 1_800_000_000_000;

export type FixtureAct =
  | readonly [seat: number, action: string, amount?: number]
  | readonly ['flop' | 'turn' | 'river'];

export interface FixtureHand {
  id: number;
  /** tournament number (T(n)); absent or null for a cash hand */
  tournament?: number | null;
  variant?: string;
  bb?: number;
  button: number;
  /** seat -> starting stack; the seat number is also the player number (U(seat)) */
  stacks: Record<number, number>;
  acts: readonly FixtureAct[];
  board?: string[];
  /** seats listed at showdown; a negative seat is listed as mucked */
  showdown?: number[];
  /** seats that won chips */
  winners?: number[];
  at?: number;
  /** write the row as hands recorded before the public node existed */
  noNodes?: boolean;
}

const FORCED = new Set(['sb', 'bb', 'ante', 'straddle', 'post']);

export function fixtureRow(h: FixtureHand): Record<string, unknown> {
  const bb = h.bb ?? 100;
  const behind = new Map<number, number>(Object.entries(h.stacks).map(([s, v]) => [Number(s), v]));
  const committed = new Map<number, number>();
  let pot = 0;
  let currentBet = 0;
  let stage = 'preflop';
  const actions: Record<string, unknown>[] = [];
  for (const act of h.acts) {
    if (act.length === 1) {
      stage = act[0];
      currentBet = 0;
      committed.clear();
      continue;
    }
    const [seat, action] = act;
    const have = behind.get(seat) ?? 0;
    const mine = committed.get(seat) ?? 0;
    const toCall = Math.max(0, currentBet - mine);
    if (FORCED.has(action)) {
      const amount = Math.min(have, act[2] ?? 0);
      behind.set(seat, have - amount);
      pot += amount;
      if (action !== 'ante') {
        committed.set(seat, mine + amount);
        currentBet = Math.max(currentBet, mine + amount);
      }
      actions.push({ seat, userId: U(seat), stage, action, amount });
      continue;
    }
    const node = { pot, toCall, currentBet, seats: [[seat, have, mine]] };
    let amount = 0;
    let paid = 0;
    if (action === 'call') {
      amount = act[2] ?? Math.min(toCall, have);
      paid = amount;
    } else if (action === 'bet' || action === 'raise' || action === 'all_in') {
      amount = act[2] ?? mine + have;
      paid = amount - mine;
    }
    behind.set(seat, have - paid);
    committed.set(seat, mine + paid);
    pot += paid;
    currentBet = Math.max(currentBet, mine + paid);
    actions.push({
      seat,
      userId: U(seat),
      stage,
      action,
      amount,
      ...(h.noNodes ? {} : { publicNode: node }),
    });
  }
  // the hand row records each player's stack at the END of the hand, after the pot is paid (handHistory.ts): the
  // winners named by the fixture share the pot, as a settlement would have left them
  const winners = h.winners ?? [];
  for (const seat of winners) behind.set(seat, (behind.get(seat) ?? 0) + pot / winners.length);
  const at = h.at ?? T0 + h.id * 60_000;
  return {
    id: H(h.id),
    created_at: new Date(at).toISOString(),
    ended_at: new Date(at).toISOString(),
    game_variant: h.variant ?? 'nlh',
    tournament_id: h.tournament ? T(h.tournament) : null,
    big_blind: bb,
    button_seat: h.button,
    players: Object.keys(h.stacks).map((s) => ({
      seat: Number(s),
      userId: U(Number(s)),
      stack: behind.get(Number(s)) ?? 0,
      // a dealt hand the table never saw: no module under test may read this
      cards: ['Xx', 'Xx'],
    })),
    actions,
    community_cards: h.board ?? [],
    showdown: (h.showdown ?? []).map((s) => ({
      user_id: U(Math.abs(s)),
      mucked: s < 0,
      hand_name: s < 0 ? null : 'Pair',
    })),
    winners: (h.winners ?? []).map((s) => ({ userId: U(s), amount: 1 })),
  };
}
