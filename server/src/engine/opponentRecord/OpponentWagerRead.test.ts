/**
 * AGGREAD v2 (opponentWagerFrequencyPricesTheCall reads his ONE record): the record's vsl cells (called, closing,
 * resolved at showdown; mucked or shown below the value class = non-value) and the posterior read. Mutation-checked
 * in l14-aggread/BUILD.md.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  setOpponentRecordSections,
} from '../opponentHud/OpponentHudProfile.js';
import {
  applyRecordVsl,
  emptyRecordSections,
  validRecordSections,
} from './OpponentRecordSections.js';
import { opponentWagerRead, wagerCellsOfProfile, type WagerCells } from './OpponentWagerRead.js';
import { OWF2_CONSTANTS } from './OpponentWagerReadConstants.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let id = 1;
type A = [number, string, string, number];
function row(acts: A[], showdown: { s: number; mucked?: boolean; name?: string }[]) {
  const h = id++;
  return {
    id: `40000000-0000-4000-8000-${String(h).padStart(12, '0')}`,
    created_at: new Date(1_800_000_000_000 + h * 1000).toISOString(),
    game_variant: 'plo5',
    tournament_id: null,
    big_blind: 2,
    button_seat: 2,
    players: [1, 2].map((s) => ({ seat: s, userId: U(s), stack: 10_000 })),
    actions: [
      [1, 'preflop', 'sb', 1],
      [2, 'preflop', 'bb', 2],
      [1, 'preflop', 'raise', 500],
      [2, 'preflop', 'call', 498],
      [1, 'flop', 'check', 0],
      [2, 'flop', 'check', 0],
      ...acts,
    ].map(([seat, stage, action, amount]) => ({
      seat,
      stage,
      action,
      amount,
      userId: U(seat as number),
    })),
    community_cards: ['Ah', '7d', '2c', '9s', '3h'],
    showdown: showdown.map((e) => ({
      user_id: U(e.s),
      mucked: e.mucked === true,
      hand_name: e.name ?? null,
    })),
    winners: [],
  };
}
function vslOf(r: unknown, seat: number) {
  const rec = handRecordFromRow(r);
  if (typeof rec === 'string') throw new Error(rec);
  const p = emptyHudProfile(U(seat), 'plo5');
  expect(applyHudHand(p, rec)).toBeNull();
  return p.orec?.vsl;
}
const BET_CALL_BET_CALL: A[] = [
  [1, 'turn', 'check', 0],
  [2, 'turn', 'bet', 500],
  [1, 'turn', 'call', 500],
  [1, 'river', 'check', 0],
  [2, 'river', 'bet', 1000],
  [1, 'river', 'call', 1000],
];
afterEach(() => setOpponentRecordSections(false));

describe('the one record: vsl (his called, closing wagers resolved at showdown)', () => {
  it('a muck after his called wagers is non-value on both streets; a shown straight is value', () => {
    setOpponentRecordSections(true);
    const muck = row(BET_CALL_BET_CALL, [
      { s: 1, name: 'One Pair' },
      { s: 2, mucked: true },
    ]);
    expect(vslOf(muck, 2)).toEqual({ 'r.stab.sm': [1, 1], 't.stab.sm': [1, 1] });
    const nuts = row(BET_CALL_BET_CALL, [
      { s: 2, name: 'Straight' },
      { s: 1, mucked: true },
    ]);
    expect(vslOf(nuts, 2)).toEqual({ 'r.stab.sm': [1, 0], 't.stab.sm': [1, 0] });
    const pair = row(BET_CALL_BET_CALL, [
      { s: 2, name: 'Two Pair' },
      { s: 1, name: 'One Pair' },
    ]);
    expect(vslOf(pair, 2)).toEqual({ 'r.stab.sm': [1, 1], 't.stab.sm': [1, 1] });
    // the caller made no wager: nothing recorded for him
    expect(vslOf(pair, 1)).toBeUndefined();
  });
  it('a wager that was raised does not close the street: the raise that was called does', () => {
    setOpponentRecordSections(true);
    const r = row(
      [
        [1, 'turn', 'check', 0],
        [2, 'turn', 'bet', 500],
        [1, 'turn', 'raise', 2000],
        [2, 'turn', 'call', 1500],
        [1, 'river', 'check', 0],
        [2, 'river', 'check', 0],
      ],
      [
        { s: 1, mucked: true },
        { s: 2, name: 'Straight' },
      ]
    );
    expect(vslOf(r, 2)).toBeUndefined();
    expect(Object.keys(vslOf(r, 1) ?? {})).toEqual(['t.raise.bg']);
  });
  it('off: no vsl and no orec (byte-identical profile)', () => {
    const p = vslOf(
      row(BET_CALL_BET_CALL, [
        { s: 1, name: 'One Pair' },
        { s: 2, mucked: true },
      ]),
      2
    );
    expect(p).toBeUndefined();
  });
  it('the section validates and sums order-free', () => {
    const a = emptyRecordSections();
    applyRecordVsl(a, [
      ['r.lead.bg', true],
      ['t.stab.sm', false],
    ]);
    const b = emptyRecordSections();
    applyRecordVsl(b, [['t.stab.sm', false]]);
    applyRecordVsl(b, [['r.lead.bg', true]]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(validRecordSections(a)).toBe(true);
    expect(validRecordSections({ ...a, vsl: { 'r.lead.bg': [1, 2] } })).toBe(false);
  });
});

const cells = (f: [number, number], s: [number, number], r?: [number, number]): WagerCells => ({
  f: { 'r.stab.hu': f },
  s: { 'r.stab': s },
  r: r ? { 'r.hu': r } : {},
});
const read = (
  c: Partial<Record<'nlh' | 'plo4' | 'plo5', WagerCells>>,
  fam: 'nlh' | 'plo4' | 'plo5' = 'plo5'
) => opponentWagerRead(c, fam, 'river', 'stab', 'hu', OWF2_CONSTANTS, 0.4)!;

describe('the v2 read', () => {
  it('an honest frequent bettor and a pure bluffer with the SAME frequency read apart (v1 read them the same)', () => {
    const people = read({});
    const honest = read({ plo5: cells([70, 49], [20, 2]) });
    const bluffer = read({ plo5: cells([70, 49], [20, 19]) });
    expect(honest.qHi).toBeLessThan(people.q);
    expect(bluffer.qLo).toBeGreaterThan(people.q);
  });
  it('frequency alone moves the read only by the measured slope, not as a bluff count', () => {
    const people = read({});
    const frequent = read({ plo5: cells([100, 80], [0, 0]) });
    expect(Math.abs(frequent.q - people.q)).toBeLessThan(0.1);
  });
  it('no count floor: his first resolved wager moves the read', () => {
    expect(read({ plo5: cells([1, 1], [1, 1]) }).q).toBeGreaterThan(
      read({ plo5: cells([1, 1], [0, 0]) }).q
    );
  });
  it('his other game is read before people on his first hand here; none anywhere = people', () => {
    const other = read({ plo4: cells([60, 40], [30, 29]) });
    expect(other.n[3]).toBe(90);
    expect(other.n[0]).toBe(0);
    expect(other.q).toBeGreaterThan(read({}).q);
    expect(read({}).n).toEqual([0, 0, 0, 0]);
  });
  it('an unmeasured cell gives no read (the price stands)', () => {
    expect(
      opponentWagerRead({}, 'plo5', 'river', 'stab', 'hu', { ...OWF2_CONSTANTS, f: {} }, 0.4)
    ).toBeNull();
  });
  it('cells come from the profile counts and the one record', () => {
    const c = wagerCellsOfProfile({
      life: { 'r.stab.hu': [10, 4], 'r.rBet.mw': [5, 1] },
      xc: { 'r.fwr.hu.opps': 3, 'r.fwr.hu.fold': 2 },
      orec: { vsl: { 'r.stab.sm': [2, 1], 'r.stab.bg': [1, 1] } },
    });
    expect(c).toEqual({
      f: { 'r.stab.hu': [10, 4], 'r.raise.mw': [5, 1] },
      s: { 'r.stab': [3, 2] },
      r: { 'r.hu': [3, 2] },
    });
  });
});
