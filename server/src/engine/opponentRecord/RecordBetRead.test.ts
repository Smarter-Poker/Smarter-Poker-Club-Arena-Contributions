/**
 * The one record's bet-read section (R7/R8/R9, bars SJ13/SJ16/SJ17): the live hand and the hands page give the same
 * derived rows; a mucked or unshown holding never counts as shown; sums are order-free; a decision reads a covered
 * opponent's OWN rows from the record and nothing from the worker's store.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { recordBetRowsOfHand } from './RecordBetRead.js';
import {
  applyRecordBetRows,
  emptyRecordSections,
  recordBetRowsForRead,
  validRecordSections,
} from './OpponentRecordSections.js';
import {
  omahaBetReadLearn,
  omahaBetReadNewStore,
  omahaBetReadOf,
  omahaBetReadUseStore,
} from '../HorseOmahaBetRead.js';
import { clearDecisionRecord, installDecisionRecord } from './OpponentRecordDecision.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const c = (rank: string, suit: string) => ({ rank, suit });
const HA = [c('A', 'spades'), c('K', 'spades'), c('Q', 'hearts'), c('J', 'clubs')];
const HB = [c('2', 'clubs'), c('3', 'clubs'), c('4', 'diamonds'), c('7', 'hearts')];
const BOARD = ['9hearts', '8diamonds', '2spades', 'Kclubs', '5spades'];
let n = 0;
function liveRow(opts: { muckA?: boolean; riverSize?: number; speed?: string } = {}) {
  n += 1;
  const pot = (p: number, toCall = 0) => ({ pot: p, toCall, currentBet: 0, seats: [[1, 1]] });
  return {
    id: `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    game_variant: 'plo4',
    tournament_id: null,
    bomb_pot: null,
    community_cards: BOARD,
    community_cards2: null,
    rit_boards: null,
    public_memory_domain: { speed: opts.speed ?? 'table', ante: 'none' },
    players: [
      { seat: 1, userId: A, cards: HA },
      { seat: 2, userId: B, cards: HB },
    ],
    actions: [
      { seat: 1, userId: A, stage: 'preflop', action: 'raise', amount: 6, origin: 'human' },
      { seat: 2, userId: B, stage: 'preflop', action: 'call', amount: 4 },
      { seat: 2, userId: B, stage: 'flop', action: 'check', amount: 0, publicNode: pot(12) },
      { seat: 1, userId: A, stage: 'flop', action: 'bet', amount: 8, publicNode: pot(12) },
      { seat: 2, userId: B, stage: 'flop', action: 'call', amount: 8, publicNode: pot(20, 8) },
      { seat: 2, userId: B, stage: 'turn', action: 'check', amount: 0, publicNode: pot(28) },
      { seat: 1, userId: A, stage: 'turn', action: 'check', amount: 0, publicNode: pot(28) },
      { seat: 2, userId: B, stage: 'river', action: 'check', amount: 0, publicNode: pot(28) },
      {
        seat: 1,
        userId: A,
        stage: 'river',
        action: 'bet',
        amount: opts.riverSize ?? 20,
        publicNode: pot(28),
      },
      {
        seat: 2,
        userId: B,
        stage: 'river',
        action: 'call',
        amount: opts.riverSize ?? 20,
        publicNode: pot(48, 20),
      },
    ],
    showdown: [
      { seat: 1, user_id: A, mucked: opts.muckA === true, hand_name: 'x' },
      { seat: 2, user_id: B, mucked: false, hand_name: 'y' },
    ],
    hole_cards: opts.muckA ? { [B]: HB } : { [A]: HA, [B]: HB },
  };
}
/** The same hand as the hands page returns it: no roster cards, no origins, the SQL-restricted reveal. */
function pageRow(live: ReturnType<typeof liveRow>) {
  const { hole_cards, players, ...rest } = live;
  return {
    ...rest,
    players: players.map(({ seat, userId }) => ({ seat, userId })),
    actions: live.actions.map(({ origin: _o, ...a }) => a),
    showdown_reveal: hole_cards,
  };
}

afterEach(() => clearDecisionRecord());

describe('the record bet-read rows of a hand', () => {
  it('live and page forms give identical rows; only derived numbers', () => {
    const live = liveRow();
    const a = recordBetRowsOfHand(live);
    const b = recordBetRowsOfHand(pageRow(live));
    expect(a).not.toBeNull();
    expect(b).toEqual(a);
    expect(JSON.stringify(a)).not.toMatch(/spades|hearts|clubs|diamonds/);
    const riv = a![A]!.o!['plo4']!.cells.river;
    const bets = riv.small.bets + riv.mid.bets + riv.big.bets;
    const shown = riv.small.shown + riv.mid.shown + riv.big.shown;
    expect(bets).toBe(1);
    expect(shown).toBe(1);
    expect(a![A]!.o!['plo4|table']).toBeTruthy();
  });
  it('a mucked bettor: his bet is never shown, whatever the roster carries', () => {
    const a = recordBetRowsOfHand(liveRow({ muckA: true }))!;
    const riv = a[A]!.o!['plo4']!.cells.river;
    expect(riv.small.shown + riv.mid.shown + riv.big.shown).toBe(0);
    expect(riv.small.bets + riv.mid.bets + riv.big.bets).toBe(1);
  });
  it('a tournament or multi-board hand adds nothing (the learners scope)', () => {
    expect(recordBetRowsOfHand({ ...liveRow(), tournament_id: 'x' })).toBeNull();
    expect(recordBetRowsOfHand({ ...liveRow(), rit_boards: [[1], [2]] })).toBeNull();
  });
  it('sums are order-free and the section validates', () => {
    const hands = [
      liveRow(),
      liveRow({ riverSize: 30 }),
      liveRow({ muckA: true }),
      liveRow({ speed: 'lightning' }),
    ];
    const build = (order: number[]) => {
      const s = emptyRecordSections();
      for (const i of order) applyRecordBetRows(s, recordBetRowsOfHand(hands[i])![A]!);
      return s;
    };
    const x = build([0, 1, 2, 3]);
    expect(JSON.stringify(build([3, 1, 0, 2]))).toBe(JSON.stringify(x));
    expect(validRecordSections(x)).toBe(true);
  });
});

describe('a decision reads a covered opponent from his record, never the worker store', () => {
  it('store row vs record row vs no record row', () => {
    const store = omahaBetReadNewStore();
    const before = omahaBetReadUseStore(store);
    try {
      // the worker store learned two shown river bets of A (the 72-hour store)
      for (const r of [liveRow(), liveRow()])
        omahaBetReadLearn({
          handKey: r.id,
          variant: 'plo4',
          mode: 'cash',
          actions: r.actions as never,
          board: r.community_cards,
          shown: new Map(Object.entries(r.hole_cards)),
          showdown: r.showdown,
        });
      const potFrac = 20 / 28;
      const storeRead = omahaBetReadOf(A, 'plo4', 'river', potFrac, false);
      expect(storeRead?.shown).toBe(2);
      // his record: five shown river bets
      const s = emptyRecordSections();
      for (let i = 0; i < 5; i++) applyRecordBetRows(s, recordBetRowsOfHand(liveRow())![A]!);
      const packet = {
        v: 1,
        ctx: { family: 'plo4', mode: 'cash', size: 'hu', speed: 'table' },
        constants: 't',
        opponents: {},
        bet: { [A]: recordBetRowsForRead(s, 'plo4') },
      };
      installDecisionRecord(packet);
      expect(omahaBetReadOf(A, 'plo4', 'river', potFrac, false)?.shown).toBe(5);
      // covered, but no rows in his record: no own record (people), never the store's two
      installDecisionRecord({ ...packet, bet: { [A]: null } });
      expect(omahaBetReadOf(A, 'plo4', 'river', potFrac, false)?.shown ?? 0).toBe(0);
      // no packet: the store's read, exactly as before
      clearDecisionRecord();
      expect(omahaBetReadOf(A, 'plo4', 'river', potFrac, false)).toEqual(storeRead);
    } finally {
      omahaBetReadUseStore(before);
    }
  });
});
