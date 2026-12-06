import { describe, expect, it } from 'vitest';
import {
  CHANCE_BEYOND_2SE,
  G1_PARTS,
  RANGE_GRADE,
  TRUTH_SPLIT_MIN_N,
  buildReport,
  decideFlags,
  g1PartOf,
  gradeHand,
  gradedG1Parts,
  gradedG2Groups,
  parseCards,
  priceSpot,
  rangeActionWeight,
  rangeGradeHand,
  rangeGroupGraded,
  rangeSection,
  renderMarkdown,
  renderRangeSection,
  validateRangeGrade,
  validationPartsNote,
  type GradedDecision,
  type RangeGradedDecision,
  type RangeSpot,
  type RawAction,
  type RawHand,
  type SeatTuple,
} from './HorseDailyDecisionGrade.js';
import { insuranceEquity } from '../engine/InsuranceEquity.js';

const cards = (s: string) => parseCards(s)!;
const seat = (n: number, stack: number, sbet: number, inv: number, flags = 0): SeatTuple => [
  n,
  stack,
  sbet,
  inv,
  0,
  0,
  flags,
];
const act = (a: Partial<RawAction> & Pick<RawAction, 'seat' | 'stage' | 'action'>): RawAction => ({
  amount: 0,
  origin: 'horse_policy',
  pot: 0,
  toCall: 0,
  currentBet: 0,
  board: '',
  seats: [],
  ...a,
});
const DRAWS = 400;

// Seat 1 a person, seats 2 and 3 Horses. PLO4, blinds 1/2, river As Td 6s 4c 9h (as in the daily grade's tests).
const BOARD = 'AsTd6s4c9h';
function riverHand(over: Partial<RawHand> = {}): RawHand {
  return {
    id: 'h1',
    created_at: '2026-11-20T20:00:00Z',
    g: 'plo4',
    bb: 2,
    tournament: false,
    ltg: false,
    bomb: false,
    build: 'x',
    facts: [
      { uid: 'p', seat: 1, net: 60, net_bb: 30, invested: 60, horse: false, alias: 'vera' },
      { uid: 'h2', seat: 2, net: -20, net_bb: -10, invested: 20, horse: true, alias: 'slow_cocoa' },
      { uid: 'h3', seat: 3, net: -60, net_bb: -30, invested: 60, horse: true, alias: 'MrFox' },
    ],
    acts: [
      act({
        seat: 1,
        stage: 'river',
        action: 'bet',
        amount: 40,
        origin: 'player',
        pot: 60,
        board: BOARD,
        seats: [seat(1, 200, 0, 20), seat(2, 200, 0, 20), seat(3, 200, 0, 20)],
      }),
      act({
        seat: 2,
        stage: 'river',
        action: 'fold',
        pot: 100,
        toCall: 40,
        currentBet: 40,
        board: BOARD,
        seats: [seat(1, 160, 40, 60), seat(2, 200, 0, 20), seat(3, 200, 0, 20)],
      }),
      act({
        seat: 3,
        stage: 'river',
        action: 'call',
        amount: 40,
        pot: 100,
        toCall: 40,
        currentBet: 40,
        board: BOARD,
        seats: [seat(1, 160, 40, 60), seat(2, 200, 0, 20, 1), seat(3, 200, 0, 20)],
      }),
    ],
    horse_cards: [
      { uid: 'h2', seat: 2, cards: ['Ah', 'Kd', '7c', '2d'] },
      { uid: 'h3', seat: 3, cards: ['Ac', 'Tc', '3d', '2h'] },
    ],
    shown: { p: ['6d', '6c', 'Kh', 'Qh'] },
    ...over,
  };
}
const rangeOf = (h: RawHand) => rangeGradeHand(h, gradeHand(h, insuranceEquity), DRAWS);

describe('range grade: one to one with the daily grade, public information only', () => {
  it('prices the same decisions in the same order, and the real-card column is exact on the river', () => {
    const h = riverHand();
    const base = gradeHand(h, insuranceEquity);
    const r = rangeOf(h);
    expect(r.map((d) => d.base)).toEqual(base);
    expect(r.map((d) => d.family)).toEqual(['postflop', 'postflop']);
    for (const d of r) {
      expect(d.ungraded).toBeNull();
      expect(Number.isFinite(d.rangeLossBb)).toBe(true);
      expect(d.ess!).toBeGreaterThanOrEqual(RANGE_GRADE.essMin);
    }
    // Real cards: the person's set of sixes beats both Horses. Folding saved the 40 call (-20 bb);
    // calling lost it (+20 bb).
    expect(r[0].realLossBb).toBeCloseTo(-20, 9);
    expect(r[1].realLossBb).toBeCloseTo(20, 9);
  });

  it("never reads a person's real cards: the range grade is identical whether or not they were shown", () => {
    const shown = rangeOf(riverHand());
    const hidden = rangeOf(riverHand({ shown: null }));
    expect(hidden.map((d) => d.rangeLossBb)).toEqual(shown.map((d) => d.rangeLossBb));
    // without the person's cards there is no ground truth, so no validation value
    expect(hidden.map((d) => d.realLossBb)).toEqual([null, null]);
    // and the daily grade's own coverage gap is exactly what this closes
    const base = gradeHand(riverHand({ shown: null }), insuranceEquity);
    expect(base[0].ungraded).toBe('person_cards_not_shown');
    expect(hidden[0].rangeLossBb).not.toBeNull();
  });

  it('is deterministic (seeded per decision)', () => {
    expect(rangeOf(riverHand()).map((d) => d.rangeLossBb)).toEqual(
      rangeOf(riverHand()).map((d) => d.rangeLossBb)
    );
  });

  it('a raise or bet narrows the range to stronger holdings by the declared weights', () => {
    expect(rangeActionWeight('raise', 0.85)).toBe(1);
    expect(rangeActionWeight('raise', 0.5)).toBe(0.15);
    expect(rangeActionWeight('preflop_open', 0.6)).toBe(0.05);
    expect(rangeActionWeight('check', 0)).toBe(1);
    // NLH river, the Horse calls 10 into 20 with one pair; against an opponent who raised the
    // flop and bet the river the call is worse than against an opponent with no voluntary action.
    const board = cards('Ks9d4c2h7s');
    const flop = board.slice(0, 3);
    const spot = (history: RangeSpot['opps'][0]['history']): RangeSpot => ({
      g: 'nlh',
      bb: 2,
      action: 'call',
      hero: cards('Kd8c'),
      board,
      pot: 30,
      pay: 10,
      potFor: 30,
      added: 10,
      heroStreetWager: 0,
      opps: [{ streetWager: 10, behind: 100, allIn: false, history, real: null }],
    });
    const passive = priceSpot(spot([]), 'range', 's', 3000).lossBb;
    const strong = priceSpot(
      spot([
        { kind: 'raise', board: flop },
        { kind: 'bet', board },
      ]),
      'range',
      's',
      3000
    ).lossBb;
    expect(strong).toBeGreaterThan(passive);
  });

  it('prices an unopened bet against checking with the declared response model', () => {
    // The Horse holds the royal flush; the opponent's real holding is the weakest high card,
    // so it continues with the floor probability 0.3: EVbet - EVcheck = 0.3 x 10 = 3 chips = 1.5 bb.
    const r = priceSpot(
      {
        g: 'nlh',
        bb: 2,
        action: 'bet',
        hero: cards('Ts3c'),
        board: cards('AsKsQsJs2d'),
        pot: 20,
        pay: 0,
        potFor: 20,
        added: 10,
        heroStreetWager: 0,
        opps: [{ streetWager: 0, behind: 100, allIn: false, history: [], real: cards('3h4c') }],
      },
      'real',
      's',
      50
    );
    expect(r.lossBb).toBeCloseTo(-1.5, 9);
  });
});

describe('range grade: the declared validation bar', () => {
  const dec = (i: number, range: number, real: number): RangeGradedDecision => ({
    base: {
      hand: `h${i}`,
      game: 'plo5',
      pool: 'table',
      street: 'flop',
      situation: 'facing 34-66% pot',
      action: 'call',
      cls: 'x',
      headsUp: true,
      persons: [i % 3 === 0 ? 'ann' : 'bob'],
      lossBb: null,
      basis: 'realised',
      ungraded: null,
    } as GradedDecision,
    family: 'postflop',
    rangeLossBb: range,
    ungraded: null,
    ess: 500,
    realLossBb: real,
  });
  const reals = Array.from({ length: 90 }, (_, i) => ((i * 37) % 41) - 20 + 0.5);

  it('passes when the range grade tracks the real-card grade', () => {
    const v = validateRangeGrade(reals.map((x, i) => dec(i, x * 0.95 + 0.1, x)));
    expect(v[0].verdict).toBe('PASS');
    expect(v[1].verdict).toBe('INCONCLUSIVE');
  });
  it('fails when the signs disagree', () => {
    const v = validateRangeGrade(reals.map((x, i) => dec(i, -x, x)));
    expect(v[0].verdict).toBe('FAIL');
    expect(v[0].all.v1).toBe(false);
  });
  it('fails on a biased mean even when the signs mostly agree', () => {
    const v = validateRangeGrade(reals.map((x, i) => dec(i, x + 8, x)));
    expect(v[0].all.v2).toBe(false);
    expect(v[0].verdict).toBe('FAIL');
  });
  it('is inconclusive below the declared minimum n', () => {
    expect(validateRangeGrade(reals.slice(0, 20).map((x, i) => dec(i, x, x)))[0].verdict).toBe(
      'INCONCLUSIVE'
    );
  });
  it('a group that fails is NOT GRADED: the miss is stated and none of its rows is flagged', () => {
    // 2026-11-27: G2 failed V2 with WooWoo excluded and its roll-up still printed FLAGGED marks
    const g2 = reals.map((x, i) => ({ ...dec(i, x + 8, x), family: 'preflop_r1' as const }));
    const s = rangeSection(g2);
    expect(s.validation[1].verdict).toBe('FAIL');
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain('**G2 preflop_r1 is NOT GRADED in this report (FAIL).** 90 of its');
    expect(md).toMatch(
      /all validation decisions: the range grade's mean is \+8\.00 bb per decision off/
    );
    expect(md).toContain('The bar is unchanged.');
    expect(md).not.toContain('FLAGGED');
    expect(md).toContain('| ALL G2 (preflop_r1) | 90 |');
    expect(md).toMatch(/\| ALL G2 \(preflop_r1\) \| 90 \|.*\| not graded \|/);
    // G1 here is inconclusive (no decisions), stated as such
    expect(md).toContain('only 0 validation decisions, below the declared 60');
  });
  it('counts coverage against the daily grade rows', () => {
    const s = rangeSection([
      dec(1, 1, 1),
      {
        ...dec(2, 1, 1),
        base: { ...dec(2, 1, 1).base, basis: null, ungraded: 'person_cards_not_shown' },
      },
      { ...dec(3, 1, 1), rangeLossBb: null, ungraded: 'range_ess_low' },
    ]);
    expect(s.coverage.realised).toEqual({ rows: 2, graded: 1, byFamily: { postflop: 1 } });
    expect(s.coverage.unshown).toEqual({ rows: 1, graded: 1, byFamily: { postflop: 1 } });
  });
});

// 2026-12-01: G2's validation truth is the stored chips-in cards (G2_TRUTH), not the showdown.
// NLH 1/2. Seat 1 a person who opens to 6 and later folds without showing; seat 2 a Horse in
// the small blind who calls (the big blind is still to act, so the call does not close the
// action: preflop_r1); seat 3 a Horse in the big blind.
function preflopHand(over: Partial<RawHand> = {}): RawHand {
  return {
    id: 'h9',
    created_at: '2026-11-30T20:00:00Z',
    g: 'nlh',
    bb: 2,
    tournament: false,
    ltg: false,
    bomb: false,
    build: 'x',
    facts: [
      { uid: 'p', seat: 1, net: -6, net_bb: -3, invested: 6, horse: false, alias: 'vera' },
      { uid: 'h2', seat: 2, net: 8, net_bb: 4, invested: 6, horse: true, alias: 'slow_cocoa' },
      { uid: 'h3', seat: 3, net: -2, net_bb: -1, invested: 2, horse: true, alias: 'MrFox' },
    ],
    acts: [
      act({
        seat: 1,
        stage: 'preflop',
        action: 'raise',
        amount: 6,
        origin: 'player',
        pot: 3,
        toCall: 2,
        currentBet: 2,
        seats: [seat(1, 200, 0, 0), seat(2, 199, 1, 1), seat(3, 198, 2, 2)],
      }),
      act({
        seat: 2,
        stage: 'preflop',
        action: 'call',
        amount: 5,
        pot: 9,
        toCall: 5,
        currentBet: 6,
        seats: [seat(1, 194, 6, 6), seat(2, 199, 1, 1), seat(3, 198, 2, 2)],
      }),
      act({
        seat: 3,
        stage: 'preflop',
        action: 'fold',
        pot: 14,
        toCall: 4,
        currentBet: 6,
        seats: [seat(1, 194, 6, 6), seat(2, 194, 6, 6), seat(3, 198, 2, 2)],
      }),
    ],
    horse_cards: [
      { uid: 'h2', seat: 2, cards: ['Ah', 'Kd'] },
      { uid: 'h3', seat: 3, cards: ['7c', '2d'] },
    ],
    shown: null,
    chipsin_cards: { p: ['Qs', 'Qc'] },
    ...over,
  };
}

describe('range grade: G2 is validated on the stored chips-in cards, an unselected truth', () => {
  it('prices a preflop decision on the cards of a person who paid and then folded unseen', () => {
    const [call] = rangeOf(preflopHand());
    expect(call.family).toBe('preflop_r1');
    expect(call.base.action).toBe('call');
    // nothing was shown: the showdown truth has no value, the chips-in truth has one
    expect(call.realLossBb).toBeNull();
    expect(Number.isFinite(call.realLossChipsInBb)).toBe(true);
    // and it is the real-card price: different cards for the person, a different value
    const [other] = rangeOf(preflopHand({ chipsin_cards: { p: ['7h', '2s'] } }));
    expect(other.realLossChipsInBb).not.toBe(call.realLossChipsInBb);
    // AK against queens is behind, AK against seven-deuce is far ahead: the call loses more against the queens
    expect(call.realLossChipsInBb!).toBeGreaterThan(other.realLossChipsInBb!);
    // the range grade itself never moves with the stored cards
    expect(other.rangeLossBb).toBe(call.rangeLossBb);
  });

  it('where the person also showed, both truths are the same number', () => {
    const [d] = rangeOf(preflopHand({ shown: { p: ['Qs', 'Qc'] } }));
    expect(d.realLossBb).not.toBeNull();
    expect(d.realLossChipsInBb).toBe(d.realLossBb);
  });

  it('a read that did not select the stored cards leaves the field absent, not null', () => {
    const h = preflopHand();
    delete h.chipsin_cards;
    const [d] = rangeOf(h);
    expect('realLossChipsInBb' in d).toBe(false);
  });

  it('never reads a person with nothing invested, a Horse row, or a person not yet in the pot', () => {
    // the fact shows nothing invested: dropped even though the row came back
    const none = preflopHand();
    none.facts![0].invested = 0;
    expect(rangeOf(none)[0].realLossChipsInBb).toBeNull();
    // a Horse's uid in the map is not a person's card
    expect(
      rangeOf(preflopHand({ chipsin_cards: { h3: ['Qs', 'Qc'] } }))[0].realLossChipsInBb
    ).toBeNull();
    // a second person still to act, with no chips in when the Horse decides: his card exists
    // only because he paid LATER, which is the showdown selection again. Not in the sample.
    const later = preflopHand({ chipsin_cards: { p: ['Qs', 'Qc'], q: ['Jh', 'Jd'] } });
    later.facts!.push({
      uid: 'q',
      seat: 4,
      net: -6,
      net_bb: -3,
      invested: 6,
      horse: false,
      alias: 'walt',
    });
    for (const a of later.acts!) a.seats = [...a.seats!, seat(4, 200, 0, 0)];
    expect(rangeOf(later)[0].realLossChipsInBb).toBeNull();
    // the same seat with a blind already posted is in the pot: in the sample
    for (const a of later.acts!) a.seats = [...a.seats!.slice(0, 3), seat(4, 198, 2, 2)];
    expect(Number.isFinite(rangeOf(later)[0].realLossChipsInBb)).toBe(true);
    // an ante alone is not chips put in by choice or by blind
    const ante: SeatTuple = [4, 199, 0, 1, 0, 1, 0];
    for (const a of later.acts!) a.seats = [...a.seats!.slice(0, 3), ante];
    expect(rangeOf(later)[0].realLossChipsInBb).toBeNull();
  });

  it('G1 carries it too (2026-12-05): a postflop decision is priced on the stored cards of a person who paid and was never shown', () => {
    const r = rangeOf(riverHand({ shown: null, chipsin_cards: { p: ['6d', '6c', 'Kh', 'Qh'] } }));
    expect(r.map((d) => d.family)).toEqual(['postflop', 'postflop']);
    // nothing was shown: the showdown truth has no value, the chips-in truth has one
    expect(r.map((d) => d.realLossBb)).toEqual([null, null]);
    expect(r.every((d) => Number.isFinite(d.realLossChipsInBb))).toBe(true);
    expect(r.map((d) => d.chipsInMiss)).toEqual([null, null]);
    // and it is the number the showdown gives when the same cards are shown
    const shown = rangeOf(riverHand({ chipsin_cards: { p: ['6d', '6c', 'Kh', 'Qh'] } }));
    expect(shown.map((d) => d.realLossChipsInBb)).toEqual(shown.map((d) => d.realLossBb));
    expect(r.map((d) => d.realLossChipsInBb)).toEqual(shown.map((d) => d.realLossBb));
    // different stored cards, a different price: the stored cards are what is priced
    const other = rangeOf(
      riverHand({ shown: null, chipsin_cards: { p: ['2c', '3c', 'Kc', 'Qd'] } })
    );
    expect(other[1].realLossChipsInBb).not.toBe(r[1].realLossChipsInBb);
    // the range grade itself never moves with them
    expect(other.map((d) => d.rangeLossBb)).toEqual(r.map((d) => d.rangeLossBb));
  });

  // NLH 1/2. Seat 1 a person who opens to 6; seat 2 a Horse with 6 behind who calls all-in
  // (the call closes the betting for it: preflop_closing, G1); seat 3 a person still to act
  // with NOTHING in the pot, who later pays (so the hand facts do store his cards).
  const closingHand = (third: SeatTuple): RawHand => ({
    id: 'h7',
    created_at: '2026-11-20T20:30:00Z',
    g: 'nlh',
    bb: 2,
    tournament: false,
    ltg: false,
    bomb: false,
    build: 'x',
    facts: [
      { uid: 'p', seat: 1, net: -6, net_bb: -3, invested: 6, horse: false, alias: 'vera' },
      { uid: 'h2', seat: 2, net: 12, net_bb: 6, invested: 6, horse: true, alias: 'slow_cocoa' },
      { uid: 'q', seat: 3, net: -6, net_bb: -3, invested: 6, horse: false, alias: 'walt' },
    ],
    acts: [
      act({
        seat: 1,
        stage: 'preflop',
        action: 'raise',
        amount: 6,
        origin: 'player',
        pot: 3,
        toCall: 2,
        currentBet: 2,
        seats: [seat(1, 200, 0, 0), seat(2, 6, 0, 0), third],
      }),
      act({
        seat: 2,
        stage: 'preflop',
        action: 'call',
        amount: 6,
        pot: 9,
        toCall: 6,
        currentBet: 6,
        seats: [seat(1, 194, 6, 6), seat(2, 6, 0, 0), third],
      }),
    ],
    horse_cards: [{ uid: 'h2', seat: 2, cards: ['Ah', 'Kd'] }],
    shown: null,
    chipsin_cards: { p: ['Qs', 'Qc'], q: ['Jh', 'Jd'] },
  });

  it('a G1 node with a live person who has no chips in yet stays out, and the reason is counted', () => {
    const [out] = rangeOf(closingHand(seat(3, 200, 0, 0)));
    expect(out.family).toBe('preflop_closing');
    expect(Number.isFinite(out.rangeLossBb)).toBe(true);
    // his cards ARE stored (he paid later) and are still not read: reading them would select
    // the sample on what he did after the decision
    expect(out.realLossChipsInBb).toBeNull();
    expect(out.chipsInMiss).toBe('person_not_in_pot');
    // the same node with his blind already in the pot is in the sample
    const [inPot] = rangeOf(closingHand(seat(3, 198, 2, 2)));
    expect(Number.isFinite(inPot.realLossChipsInBb)).toBe(true);
    expect(inPot.chipsInMiss).toBeNull();
    // chips in, but no stored card: out, for the other reason
    const noCard = closingHand(seat(3, 198, 2, 2));
    noCard.chipsin_cards = { p: ['Qs', 'Qc'] };
    expect(rangeOf(noCard)[0]).toMatchObject({
      realLossChipsInBb: null,
      chipsInMiss: 'card_not_stored',
    });
    // a fact that shows nothing invested is never read, even if a card row came back for it
    const unpaid = closingHand(seat(3, 198, 2, 2));
    unpaid.facts![2].invested = 0;
    expect(rangeOf(unpaid)[0].realLossChipsInBb).toBeNull();
  });

  const dec2 = (i: number, range: number, showdown: number | null, chipsIn?: number | null) => {
    const d: RangeGradedDecision = {
      base: {
        hand: `h${i}`,
        game: 'nlh',
        pool: 'table',
        street: 'preflop',
        situation: 'facing open',
        action: 'call',
        cls: 'x',
        headsUp: i % 2 === 0,
        persons: [i % 3 === 0 ? 'ann' : 'bob'],
        lossBb: null,
        basis: 'realised',
        ungraded: null,
      } as GradedDecision,
      family: 'preflop_r1',
      rangeLossBb: range,
      ungraded: null,
      ess: 500,
      realLossBb: showdown,
    };
    if (chipsIn !== undefined) d.realLossChipsInBb = chipsIn;
    return d;
  };
  const reals = Array.from({ length: 180 }, (_, i) => ((i * 37) % 41) - 20 + 0.5);

  it('G2 passes on the unselected truth while the showdown-only sample still fails beside it', () => {
    // the showdown sample is biased by 8 bb (selected holdings); the chips-in truth tracks the range
    const s = rangeSection(reals.map((x, i) => dec2(i, x * 0.95 + 0.1, x - 8, x)));
    const g2 = s.validation[1];
    expect(g2).toMatchObject({ group: 'G2 preflop_r1', truth: 'chips_in', verdict: 'PASS' });
    expect(g2.all.n).toBe(180);
    expect(g2.showdownOnly).toMatchObject({ verdict: 'FAIL' });
    expect(g2.showdownOnly!.all.v2).toBe(false);
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain('| G2 preflop_r1 (chips-in cards, all, information) | 180 |');
    expect(md).toContain('| G2 preflop_r1 (showdown only, comparison) | 180 |');
    expect(md).toContain('decides nothing');
    expect(md).not.toMatch(/G2 preflop_r1[^|*]* is NOT GRADED/);
    expect(md).toContain('| G2 preflop_r1, two-way ALONE (decides) | 90 |');
    expect(md).toContain('| G2 preflop_r1, three or more ALONE (decides) | 90 |');
    expect(md).toContain('Both passed.');
    expect(md).toContain('### G2 preflop realisation-1 roll-up\n');
  });

  it('THE BAR IS NOT LOOSENED: G2 fails on the unselected truth even when the showdown sample passes', () => {
    const s = rangeSection(reals.map((x, i) => dec2(i, x * 0.95 + 0.1, x, x - 8)));
    const g2 = s.validation[1];
    expect(g2).toMatchObject({ truth: 'chips_in', verdict: 'FAIL' });
    expect(g2.showdownOnly).toMatchObject({ verdict: 'PASS' });
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain(
      '**G2 preflop_r1, two-way is NOT GRADED in this report (FAIL).** 90 of its'
    );
    expect(md).toContain('so the miss is range error, not showdown selection');
    expect(md).toContain('**G2 preflop_r1, three or more is NOT GRADED in this report (FAIL).**');
    expect(md).toContain('Neither passed: no G2 row is graded.');
    expect(md).not.toContain('FLAGGED');
    expect(md).toMatch(/\| ALL G2 \(preflop_r1\) \| 180 \|.*\| not graded \|/);
    // the thresholds are the declared ones
    expect(RANGE_GRADE.validation).toEqual({
      minN: 60,
      signAgreement: 0.7,
      signMinAbsBb: 1,
      seMultiple: 2,
      relTolerance: 0.25,
    });
  });

  it('the G2 gap and the G2 roll-up are also printed by players in the pot, and decide nothing', () => {
    // 2026-12-01: a preflop fold prices as a loss two-way and as right three-way or more
    // (the all-equity-realised pricing), so a G2 row must be readable through that split
    const s = rangeSection(reals.map((x, i) => dec2(i, x * 0.95 + 0.1, x - 8, x)));
    expect(s.validation[1].byPlayers!.map((r) => [r.key, r.check.n])).toEqual([
      ["Hold'em, two-way", 90],
      ["Hold'em, three or more", 90],
      ['PLO, two-way', 0],
      ['PLO, three or more', 0],
    ]);
    expect(s.validation[0].byPlayers).toBeUndefined();
    expect(s.rollupG2ByPlayers!.map((r) => [r.key, r.n, r.clusters])).toEqual([
      ['nlh table | preflop | call | three or more', 90, 90],
      ['nlh table | preflop | call | two-way', 90, 90],
    ]);
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain('#### G2 validation gap by players in the pot when the Horse decided');
    expect(md).toContain("| Hold'em, two-way | 90 |");
    expect(md).not.toContain('| PLO, two-way |');
    expect(md).toContain('### G2 roll-up by players in the pot');
    expect(md).toContain('| nlh table / preflop / call / two-way | 90 | 90 |');
    // the split rows carry no mark column: no flag is taken on them
    const row = md.split('\n').find((l) => l.startsWith('| nlh table / preflop / call / two-way'))!;
    expect(row.split('|').length).toBe(7);
    // and the verdict is the groups' own (each alone), not this split's
    expect(s.validation[1].verdict).toBe('PASS');
  });

  it('G2 IS TWO GROUPS: two-way that fails alone is not graded and no longer sinks three-or-more', () => {
    // three or more tracks the truth; two-way (the even decisions) is 8 bb off
    const ds = reals.map((x, i) => dec2(i, x * 0.95 + 0.1 + (i % 2 === 0 ? 8 : 0), null, x));
    const s = rangeSection(ds);
    const g2 = s.validation[1];
    expect(g2.groups!.map((g) => [g.key, g.decisions, g.verdict])).toEqual([
      ['two-way', 90, 'FAIL'],
      ['three or more', 90, 'PASS'],
    ]);
    // as ONE group this day failed and all 180 decisions went ungraded
    expect(g2.all.v2).toBe(false);
    // now G2 is graded because one group passed alone, and its rows hold that group only
    expect(g2.verdict).toBe('PASS');
    expect(s.rollupG2.reduce((t, r) => t + r.n, 0)).toBe(90);
    expect(s.overall.find((r) => r.key.startsWith('ALL G2 (preflop_r1)'))!.n).toBe(90);
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain(
      'Only **three or more** passed: the G2 rows below hold the three or more decisions only.'
    );
    expect(md).toContain(
      '**G2 preflop_r1, two-way is NOT GRADED in this report (FAIL).** 90 of its'
    );
    expect(md).not.toContain('G2 preflop_r1, three or more is NOT GRADED');
    expect(md).toContain('| G2 preflop_r1, two-way ALONE (decides) | 90 |');
    expect(md).toContain('| G2 preflop_r1, three or more ALONE (decides) | 90 |');
    expect(md).toMatch(
      /\| G2 preflop_r1 \(chips-in cards, all, information\) \| 180 \|.*\*\*FAIL\*\* \|/
    );
    // the split table still shows both, for reading
    expect(s.rollupG2ByPlayers!.map((r) => r.n)).toEqual([90, 90]);
    // the mirror: only two-way passes
    const t = rangeSection(
      reals.map((x, i) => dec2(i, x * 0.95 + 0.1 + (i % 2 === 0 ? 0 : 8), null, x))
    );
    expect(t.validation[1].groups!.map((g) => g.verdict)).toEqual(['PASS', 'FAIL']);
    expect(t.rollupG2.reduce((u, r) => u + r.n, 0)).toBe(90);
  });

  it('a whole-G2 pass is not enough: a group is never graded on the strength of the other', () => {
    // 100 decisions, 50 in each group: the whole passes its own checks, each group is under the minimum n
    const ds = reals.slice(0, 100).map((x, i) => dec2(i, x * 0.95 + 0.1, null, x));
    const g2 = validateRangeGrade(ds)[1];
    expect(g2.all).toMatchObject({ n: 100, v1: true, v2: true });
    expect(g2.groups!.map((g) => g.verdict)).toEqual(['INCONCLUSIVE', 'INCONCLUSIVE']);
    expect(g2.verdict).toBe('INCONCLUSIVE');
    expect([...gradedG2Groups([g2])!]).toEqual([]);
    const md = renderRangeSection(rangeSection(ds)).join('\n');
    expect(md).toContain('**G2 preflop_r1, two-way is NOT GRADED in this report (INCONCLUSIVE).**');
    expect(md).toMatch(
      /\| G2 preflop_r1 \(chips-in cards, all, information\) \| 100 \|.*\*\*PASS\*\* \|/
    );
    // each group is judged with ITS OWN most frequent person excluded, under the declared thresholds
    const both = validateRangeGrade(reals.map((x, i) => dec2(i, x * 0.95 + 0.1, null, x)))[1];
    for (const g of both.groups!) {
      expect(g.all.n).toBe(90);
      expect(g.excludingTopPerson!.n).toBeLessThan(90);
      expect(g.verdict).toBe('PASS');
    }
    expect(RANGE_GRADE.validation).toMatchObject({ minN: 60, seMultiple: 2, relTolerance: 0.25 });
  });

  it('without the chips-in truth G2 stays one group on the showdown sample, as before', () => {
    const g2 = validateRangeGrade(reals.map((x, i) => dec2(i, x * 0.95 + 0.1, x)))[1];
    expect(g2.groups).toBeUndefined();
    expect(gradedG2Groups([g2])).toBeNull();
    const s = rangeSection(reals.map((x, i) => dec2(i, x * 0.95 + 0.1, x)));
    expect(s.rollupG2.reduce((t, r) => t + r.n, 0)).toBe(180);
  });

  it('too few unselected decisions is INCONCLUSIVE, never a pass borrowed from the showdown sample', () => {
    const ds = reals.map((x, i) => dec2(i, x, x, i < 20 ? x : null));
    const g2 = validateRangeGrade(ds)[1];
    expect(g2.all.n).toBe(20);
    expect(g2.verdict).toBe('INCONCLUSIVE');
    expect(g2.showdownOnly!.verdict).toBe('PASS');
  });

  it('a report whose read did not select the stored cards is judged on the showdown, as before', () => {
    const g2 = validateRangeGrade(reals.map((x, i) => dec2(i, x * 0.95 + 0.1, x)))[1];
    expect(g2).toMatchObject({ truth: 'showdown', verdict: 'PASS' });
    expect(g2.showdownOnly).toBeUndefined();
  });

  // 2026-12-05: G1 is judged on the same unselected truth (G1_TRUTH).
  const dec1 = (
    i: number,
    range: number,
    showdown: number | null,
    chipsIn?: number | null,
    over: Partial<GradedDecision> = {}
  ): RangeGradedDecision => {
    const d = dec2(i, range, showdown, chipsIn);
    return {
      ...d,
      base: { ...d.base, street: 'flop', ...over } as GradedDecision,
      family: 'postflop',
    };
  };

  it('G1 passes on the unselected truth while the showdown-only sample still fails beside it', () => {
    // the showdown sample is biased by 8 bb (holdings that went on); the chips-in truth tracks the range
    const s = rangeSection(reals.map((x, i) => dec1(i, x * 0.95 + 0.1, x - 8, x)));
    const g1 = s.validation[0];
    expect(g1).toMatchObject({
      group: 'G1 postflop + preflop_closing',
      truth: 'chips_in',
      verdict: 'PASS',
    });
    expect(g1.all.n).toBe(180);
    expect(g1.groups).toBeUndefined();
    expect(g1.showdownOnly).toMatchObject({ verdict: 'FAIL' });
    expect(g1.showdownOnly!.all.v2).toBe(false);
    const md = renderRangeSection(s).join('\n');
    // 2026-12-05 (G1_PARTS): the whole-G1 row is information; the game's own row decides
    expect(md).toContain(
      '| G1 postflop + preflop_closing (chips-in cards, all, information: not the verdict) | 180 |'
    );
    expect(md).toContain("| G1 postflop + preflop_closing, Hold'em cash ALONE (decides) | 180 |");
    expect(md).toContain('| G1 postflop + preflop_closing (showdown only, comparison) | 180 |');
    expect(md).toMatch(
      /G1 is judged per game, on the rows marked "ALONE" \(.*\), on the chips-in cards: the 180 of its 180/
    );
    expect(md).not.toMatch(/G1 postflop \+ preflop_closing is NOT GRADED/);
    expect(md).toContain('### G1 roll-up (rows with n >= 10 or a positive mean)\n');
  });

  it('THE BAR IS NOT LOOSENED: G1 fails on the unselected truth even when the showdown sample passes', () => {
    const s = rangeSection(reals.map((x, i) => dec1(i, x * 0.95 + 0.1, x, x - 8)));
    const g1 = s.validation[0];
    expect(g1).toMatchObject({ truth: 'chips_in', verdict: 'FAIL' });
    expect(g1.all.v2).toBe(false);
    expect(g1.showdownOnly).toMatchObject({ verdict: 'PASS' });
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain(
      "**G1 postflop + preflop_closing, Hold'em cash is NOT GRADED in this report (FAIL).** 180 of its"
    );
    expect(md).toContain('so the miss is range error, not showdown selection');
    expect(md).toMatch(
      /\| G1 postflop \+ preflop_closing \(showdown only, comparison\) \| 180 \|.*\*\*PASS\*\* \|/
    );
    expect(md).toContain('- NOT GRADED: validation did not pass, no flag');
    expect(md).not.toContain('FLAGGED');
    expect(md).toMatch(/\| ALL G1 \(postflop \+ preflop_closing\) \| 180 \|.*\| not graded \|/);
  });

  it('too few unselected G1 decisions is NOT GRADED with the reason, never a pass by smallness or one borrowed from the showdown', () => {
    const s = rangeSection(reals.map((x, i) => dec1(i, x, x, i < 20 ? x : null)));
    const g1 = s.validation[0];
    expect(g1.all.n).toBe(20);
    expect(g1.verdict).toBe('INCONCLUSIVE');
    expect(g1.showdownOnly!.verdict).toBe('PASS');
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain(
      "**G1 postflop + preflop_closing, Hold'em cash is NOT GRADED in this report (INCONCLUSIVE).**"
    );
    expect(md).toContain('only 20 validation decisions, below the declared 60');
  });

  it('G1 is judged again with its own most frequent person excluded, on the chips-in truth', () => {
    // every third decision is against ann (60), the rest against bob (120, the most frequent).
    // The range is right against bob and 8 bb off against ann: with bob excluded it fails.
    const ds = reals.map((x, i) => dec1(i, x * 0.95 + 0.1, x, i % 3 === 0 ? x - 8 : x));
    const g1 = validateRangeGrade(ds)[0];
    expect(g1.topPerson).toBe('bob');
    expect(g1.excludingTopPerson!.n).toBe(60);
    expect(g1.excludingTopPerson!.v2).toBe(false);
    expect(g1.verdict).toBe('FAIL');
  });

  it('a read that did not select the stored cards judges G1 on the showdown, as before', () => {
    const g1 = validateRangeGrade(
      reals.map((x, i) => ({ ...dec2(i, x * 0.95 + 0.1, x), family: 'postflop' as const }))
    )[0];
    expect(g1).toMatchObject({ truth: 'showdown', verdict: 'PASS' });
    expect(g1.showdownOnly).toBeUndefined();
    expect(g1.coverage).toBeUndefined();
    expect(g1.bySpot).toBeUndefined();
  });

  it('the report says what share of each group is in the sample and why the rest is not', () => {
    const ds = reals.map((x, i) => {
      const d = dec1(i, x * 0.95 + 0.1, null, i < 150 ? x : null);
      d.chipsInMiss = i < 150 ? null : i < 170 ? 'person_not_in_pot' : 'card_not_stored';
      return d;
    });
    const s = rangeSection(ds);
    expect(s.validation[0].coverage).toEqual({
      rangeGraded: 180,
      onTruth: 150,
      personNotInPot: 20,
      cardNotStored: 10,
      horseCardsMissing: 0,
    });
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain(
      '- G1 validation sample: 150 of 180 range-graded decisions (83.3%). Left out 30: 20 where a live person had no chips in the pot yet at the node'
    );
    expect(md).toContain('10 where a person had chips in and no card is stored');
  });

  it('the G1 split by game, cash or tournament, and street decides nothing and never shows a handful of hands', () => {
    // 171 flop decisions and 9 river decisions (under the 10 a split must hold)
    const ds = reals.map((x, i) =>
      dec1(i, x * 0.95 + 0.1, null, x, i < 9 ? { street: 'river', pool: 'tournament' } : {})
    );
    const g1 = validateRangeGrade(ds)[0];
    expect(g1.bySpot!.map((r) => [r.key, r.check.n])).toEqual([["Hold'em, cash, flop", 171]]);
    expect(g1.bySpotSmall).toBe(9);
    expect(JSON.stringify(g1)).not.toContain('river');
    const md = renderRangeSection(rangeSection(ds)).join('\n');
    expect(md).toContain("| Hold'em, cash, flop | 171 |");
    expect(md).not.toMatch(/tournament, river/);
    expect(md).toContain(
      'A split with fewer than 10 decisions is not shown (9 decisions sit in such splits)'
    );
    // the split never changes the verdict
    expect(g1.verdict).toBe('PASS');
  });

  it('nothing of the stored cards leaves the report for G1 either: no card, no hand id, no per-decision reason', () => {
    const report = buildReport({
      command: 'test',
      startMs: Date.parse('2026-11-20T19:30:00Z'),
      endMs: Date.parse('2026-11-20T21:00:00Z'),
      hands: [
        riverHand({ shown: null, chipsin_cards: { p: ['6d', '6c', 'Kh', 'Qh'] } }),
        closingHand(seat(3, 200, 0, 0)),
      ],
      equity: insuranceEquity,
      rangeGrade: true,
      rangeDraws: DRAWS,
    });
    const g1 = report.range!.validation[0];
    expect(g1).toMatchObject({ truth: 'chips_in' });
    // the two river decisions are in the sample; the closing call with a person not yet in the pot is not
    expect(g1.all.n).toBe(2);
    expect(g1.coverage).toMatchObject({ rangeGraded: 3, onTruth: 2, personNotInPot: 1 });
    const json = JSON.stringify(report);
    const md = renderMarkdown(report, null, null);
    for (const text of [json, md]) {
      expect(text).not.toMatch(
        /chipsin_cards|allin_cards|realLossChipsInBb|realLossBb|chipsInMiss/
      );
      expect(text).not.toMatch(/person_not_in_pot|card_not_stored/);
      // the stored cards of both people, in any spelling the report could carry
      expect(text).not.toMatch(/\b(6d|6c|Kh|Qh|Qs|Qc|Jh|Jd)\b/);
      expect(text).not.toMatch(/\b(h1|h7)\b/);
      // no user id
      expect(text).not.toMatch(/"uid"/);
    }
    // the real-card grade did not use them: the person's cards were never shown, so its
    // rows for these decisions stay as they are without the stored cards
    const without = buildReport({
      command: 'test',
      startMs: Date.parse('2026-11-20T19:30:00Z'),
      endMs: Date.parse('2026-11-20T21:00:00Z'),
      hands: [
        riverHand({ shown: null }),
        { ...closingHand(seat(3, 200, 0, 0)), chipsin_cards: undefined },
      ],
      equity: insuranceEquity,
      rangeGrade: true,
      rangeDraws: DRAWS,
    });
    const strip = (r: typeof report) => JSON.stringify({ ...r, range: undefined });
    expect(strip(report)).toBe(strip(without));
  });

  it('nothing of the stored cards leaves the report: aggregates only, in the markdown and the JSON', () => {
    const report = buildReport({
      command: 'test',
      startMs: Date.parse('2026-11-30T19:00:00Z'),
      endMs: Date.parse('2026-11-30T21:00:00Z'),
      hands: [preflopHand()],
      equity: insuranceEquity,
      rangeGrade: true,
      rangeDraws: DRAWS,
    });
    expect(report.range!.validation[1]).toMatchObject({ truth: 'chips_in' });
    // both Horse decisions of the hand (the call, and the big blind's fold) are in the sample
    expect(report.range!.validation[1].all.n).toBe(2);
    const json = JSON.stringify(report);
    const md = renderMarkdown(report, null, null);
    for (const text of [json, md]) {
      expect(text).not.toMatch(/chipsin_cards|allin_cards|realLossChipsInBb|realLossBb/);
      expect(text).not.toMatch(/\b(Qs|Qc|Ah|Kd|7c|2d)\b/);
      expect(text).not.toMatch(/\bh9\b/);
    }
  });
});

// 2026-12-05: G1 is decided per game (G1_PARTS). One gap and one bar for the whole of G1 let
// PLO cash's big pots set the standard error for every game, and let PLO cash's failure
// switch every other game off.
describe('range grade: G1 is decided per game, each under the same bar', () => {
  type Where = Pick<GradedDecision, 'game' | 'pool'>;
  const HC: Where = { game: 'nlh', pool: 'table' };
  const HT: Where = { game: 'nlh', pool: 'tournament' };
  const PC: Where = { game: 'plo5', pool: 'table' };
  const PT: Where = { game: 'plo4', pool: 'tournament' };
  const at = (
    w: Where,
    i: number,
    range: number,
    real: number | null,
    person = i % 3 === 0 ? 'ann' : 'bob'
  ): RangeGradedDecision => ({
    base: {
      hand: `${w.game}-${w.pool}-${i}`,
      game: w.game,
      pool: w.pool,
      street: 'flop',
      situation: 'facing 34-66% pot',
      action: 'call',
      cls: 'x',
      headsUp: true,
      persons: [person],
      lossBb: null,
      basis: 'realised',
      ungraded: null,
    } as GradedDecision,
    family: 'postflop',
    rangeLossBb: range,
    ungraded: null,
    ess: 500,
    realLossBb: null,
    realLossChipsInBb: real,
  });
  const xs = (n: number) => Array.from({ length: n }, (_, i) => ((i * 37) % 41) - 20 + 0.5);
  // a zero-mean wobble: exactly zero over any 15 consecutive i, and over each person's share of them
  const wobble = (i: number) => (i % 5) - 2;
  /** a game priced right: big pots (scale) and a wide but centred pricing error */
  const right = (w: Where, n: number, scale: number, noise: number) =>
    xs(n).map((x, i) => at(w, i, x * scale + wobble(i) * noise, x * scale));
  /** a game priced `off` bb per decision away from the real cards */
  const wrong = (w: Where, n: number, scale: number, off: number) =>
    xs(n).map((x, i) => at(w, i, x * scale + off, x * scale));
  const g1Of = (ds: RangeGradedDecision[]) => validateRangeGrade(ds)[0];
  const partRows = (ds: RangeGradedDecision[]) =>
    g1Of(ds).parts!.map((p) => [p.key, p.decisions, p.verdict]);

  it('the four parts are the game family by cash or tournament, and every G1 decision is in exactly one', () => {
    expect(G1_PARTS).toEqual(["Hold'em cash", "Hold'em tournament", 'PLO cash', 'PLO tournament']);
    expect(g1PartOf(HC)).toBe("Hold'em cash");
    expect(g1PartOf(HT)).toBe("Hold'em tournament");
    expect(g1PartOf(PC)).toBe('PLO cash');
    expect(g1PartOf(PT)).toBe('PLO tournament');
    expect(g1PartOf({ game: 'plo6', pool: 'Lightning' })).toBe('PLO cash');
    expect(g1PartOf({ game: 'nlh', pool: 'Lightning' })).toBe("Hold'em cash");
  });

  it("a game with big pots no longer hides another game's error", () => {
    // PLO cash: pots ten times the size, priced right with a wide centred error.
    // Hold'em tournament: small pots, and the range is 1.5 bb per decision off.
    const ds = [...right(PC, 90, 10, 8), ...wrong(HT, 90, 0.2, 1.5)];
    const s = rangeSection(ds);
    const g1 = s.validation[0];
    // as ONE group the 1.5 bb error sits inside the bar the PLO cash pots set: it passed, and
    // those keys still say so (they keep their meaning for the whole of G1)
    expect(g1.all.n).toBe(180);
    expect(g1.all.diff).toBeCloseTo(0.75, 1);
    expect(g1.all.v2).toBe(true);
    expect(g1.verdict).toBe('PASS');
    // alone, the Hold'em tournament part fails and PLO cash passes
    expect(partRows(ds)).toEqual([
      ["Hold'em cash", 0, 'INCONCLUSIVE'],
      ["Hold'em tournament", 90, 'FAIL'],
      ['PLO cash', 90, 'PASS'],
      ['PLO tournament', 0, 'INCONCLUSIVE'],
    ]);
    expect(g1.parts![1].all.diff).toBeCloseTo(1.5, 6);
    expect(g1.parts![1].all.v2).toBe(false);
    expect(g1.partsVerdict).toBe('PASS');
    expect([...gradedG1Parts(s.validation)!]).toEqual(['PLO cash']);
    // the G1 rows hold the passing game only: the mispriced game's decisions carry no flag
    expect(s.rollupG1.map((r) => [r.key, r.n])).toEqual([['plo5 table | flop | call', 90]]);
    expect(s.overall.find((r) => r.key === 'ALL G1 (postflop + preflop_closing)')!.n).toBe(90);
    const md = renderRangeSection(s).join('\n');
    expect(md).toMatch(
      /\| G1 postflop \+ preflop_closing \(chips-in cards, all, information: not the verdict\) \| 180 \|.*\*\*PASS\*\* \|/
    );
    expect(md).toMatch(
      /\| G1 postflop \+ preflop_closing, Hold'em tournament ALONE \(decides\) \| 90 \|.*\*\*FAIL\*\* \|/
    );
    expect(md).toMatch(
      /\| G1 postflop \+ preflop_closing, PLO cash ALONE \(decides\) \| 90 \|.*\*\*PASS\*\* \|/
    );
    // a game with no decision today has no row and no "not graded" line
    expect(md).not.toContain('PLO tournament ALONE');
    expect(md).not.toContain("Hold'em cash ALONE");
    expect(md).not.toContain("Hold'em cash is NOT GRADED");
    expect(md).toContain(
      "**G1 postflop + preflop_closing, Hold'em tournament is NOT GRADED in this report (FAIL).** 90 of its"
    );
    expect(md).toContain(
      'Passed: **PLO cash**. The G1 rows below hold those decisions only (90 of 180 range-graded G1 decisions).'
    );
    expect(md).toContain(
      '### G1 roll-up (rows with n >= 10 or a positive mean) - the games that passed only: PLO cash\n'
    );
    expect(md).not.toContain('nlh tournament / flop / call');
  });

  it("one game's failure no longer switches off the grading of the others, and their rows are flagged as before", () => {
    // PLO cash is 30 bb off (the Nov 22 and 23 shape); Hold'em tournament is priced right and
    // its Horses lose 2 bb per decision there
    const lossy = xs(90).map((x, i) => at(HT, i, 2 + x * 0.02 + wobble(i) * 0.1, 2 + x * 0.02));
    const ds = [...wrong(PC, 90, 10, 30), ...lossy];
    const s = rangeSection(ds);
    const g1 = s.validation[0];
    // the whole of G1 fails its one bar: before, nothing of G1 was graded that day
    expect(g1.verdict).toBe('FAIL');
    expect(partRows(ds)).toEqual([
      ["Hold'em cash", 0, 'INCONCLUSIVE'],
      ["Hold'em tournament", 90, 'PASS'],
      ['PLO cash', 90, 'FAIL'],
      ['PLO tournament', 0, 'INCONCLUSIVE'],
    ]);
    expect(g1.partsVerdict).toBe('PASS');
    expect(rangeGroupGraded(g1)).toBe(true);
    expect(s.rollupG1.map((r) => [r.key, r.n])).toEqual([['nlh tournament | flop | call', 90]]);
    const note = decideFlags([], s, null, Date.parse('2026-12-05T11:00:00Z'));
    const row = s.rollupG1[0];
    expect(row.p).not.toBeNull();
    expect(row).toMatchObject({ flagged: true, flaggedBy: 'fdr' });
    expect(
      note.families.find((f) => f.name.startsWith('range grade roll-up rows ('))
    ).toMatchObject({ flagged: 2 });
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain('| nlh tournament / flop / call | 90 | 90 |');
    expect(md).toMatch(/\| nlh tournament \/ flop \/ call \| 90 \| 90 \|.*\| FLAGGED \|/);
    expect(md).not.toContain('plo5 table / flop / call');
    expect(md).toContain(
      '**G1 postflop + preflop_closing, PLO cash is NOT GRADED in this report (FAIL).** 90 of its'
    );
    expect(md).not.toContain(
      '- NOT GRADED: validation did not pass, no flag\n\n| row | n | hands | mean bb | SE | mark |\n|---|---|---|---|---|---|\n| nlh'
    );
  });

  it('a part with too little data is NOT GRADED with the reason, never a pass by smallness, and the others are graded', () => {
    const ds = [...right(HT, 90, 0.2, 0.1), ...right(HC, 40, 1, 0.5)];
    const s = rangeSection(ds);
    const g1 = s.validation[0];
    expect(partRows(ds)).toEqual([
      ["Hold'em cash", 40, 'INCONCLUSIVE'],
      ["Hold'em tournament", 90, 'PASS'],
      ['PLO cash', 0, 'INCONCLUSIVE'],
      ['PLO tournament', 0, 'INCONCLUSIVE'],
    ]);
    // its own checks would pass: smallness is still not a pass
    expect(g1.parts![0].all).toMatchObject({ n: 40, v1: true, v2: true });
    expect(s.rollupG1.map((r) => [r.key, r.n])).toEqual([['nlh tournament | flop | call', 90]]);
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain(
      "**G1 postflop + preflop_closing, Hold'em cash is NOT GRADED in this report (INCONCLUSIVE).** 40 of its"
    );
    expect(md).toContain('only 40 validation decisions, below the declared 60');
    // too few is said as too few: not as a miss, and not as range error
    const line = md.split('\n').find((l) => l.includes("Hold'em cash is NOT GRADED"))!;
    expect(line).toContain(
      'Too few decisions on the unselected sample (every live person had chips in before the Horse decided) to judge it today: that is neither a pass nor a finding against the range.'
    );
    expect(line).not.toContain('range error, not showdown selection');
    expect(md).toContain(
      "Passed: **Hold'em tournament**. The G1 rows below hold those decisions only (90 of 130 range-graded G1 decisions)."
    );
  });

  it('a whole-G1 pass is not enough: no game is graded on the strength of the others', () => {
    // 45 decisions in each of the four games, all priced right: the whole passes, no part has 60
    const ds = [
      ...right(HC, 45, 1, 0.5),
      ...right(HT, 45, 0.2, 0.1),
      ...right(PC, 45, 10, 8),
      ...right(PT, 45, 0.5, 0.2),
    ];
    const s = rangeSection(ds);
    const g1 = s.validation[0];
    expect(g1.all.n).toBe(180);
    expect(g1.verdict).toBe('PASS');
    expect(g1.parts!.map((p) => p.verdict)).toEqual(Array(4).fill('INCONCLUSIVE'));
    expect(g1.partsVerdict).toBe('INCONCLUSIVE');
    expect(rangeGroupGraded(g1)).toBe(false);
    expect([...gradedG1Parts(s.validation)!]).toEqual([]);
    // nothing passed: the rows keep every decision and all are marked not graded, no flag
    expect(s.rollupG1.reduce((t, r) => t + r.n, 0)).toBe(180);
    decideFlags([], s, null, Date.parse('2026-12-05T11:00:00Z'));
    for (const r of [...s.rollupG1, ...s.overall])
      expect(r).toMatchObject({ flagged: false, watch: false, p: null });
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain('None passed: no G1 row is graded.');
    expect(md).toContain('- NOT GRADED: validation did not pass, no flag');
    expect(md).toMatch(/\| ALL G1 \(postflop \+ preflop_closing\) \| 180 \|.*\| not graded \|/);
    expect(md).not.toContain('FLAGGED');
  });

  it('each game is judged again with ITS OWN most frequent person excluded', () => {
    // Hold'em cash: ann is in 60 of its 90 decisions (its own most frequent person), and the
    // range is 8 bb off against bob. PLO cash: bob is in 120 of 180, priced right.
    const hc = xs(90).map((x, i) =>
      i % 3 === 0 ? at(HC, i, x + 8, x, 'bob') : at(HC, i, x + wobble(i) * 0.3, x, 'ann')
    );
    const ds = [...hc, ...right(PC, 180, 10, 8)];
    const g1 = g1Of(ds);
    // the whole group's most frequent person is bob; Hold'em cash's own is ann
    expect(g1.topPerson).toBe('bob');
    const part = g1.parts![0];
    expect(part.topPerson).toBe('ann');
    expect(part.excludingTopPerson!.n).toBe(30);
    expect(part.excludingTopPerson!.v2).toBe(false);
    expect(part.verdict).toBe('FAIL');
    expect(g1.parts![2]).toMatchObject({ key: 'PLO cash', topPerson: 'bob', verdict: 'PASS' });
    expect(g1.parts![2].excludingTopPerson!.n).toBe(60);
  });

  it('the bar is not loosened for the number of parts: the report says how many were checked and what chance alone would fail', () => {
    expect(RANGE_GRADE.validation).toEqual({
      minN: 60,
      signAgreement: 0.7,
      signMinAbsBb: 1,
      seMultiple: 2,
      relTolerance: 0.25,
    });
    expect(CHANCE_BEYOND_2SE).toBe(0.0455);
    const ds = [...right(HT, 90, 0.2, 0.1), ...right(PC, 90, 10, 8), ...right(HC, 40, 1, 0.5)];
    const s = rangeSection(ds);
    const note = validationPartsNote(s.validation);
    // two G1 games have the minimum; the third has decisions but too few; G2 has none today
    expect(note).toMatchObject({ split: true, checked: 2, notEnough: 1 });
    expect(note.perWeekLow).toBeCloseTo(2 * 7 * 0.0455, 10);
    expect(note.perWeekHigh).toBeCloseTo(2 * 7 * (1 - 0.9545 ** 2), 10);
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain(
      'Parts checked today: 2, each ALONE against the same bar (1 more had decisions but fewer than the declared 60: not graded today, never a pass by smallness). The bar is NOT widened for the number of parts.'
    );
    expect(md).toContain(
      'so 2 parts are expected to give about 0.6 chance failures per seven daily reports, and up to 1.2 because each part is checked twice'
    );
    // six parts (four games and G2's two groups), every one with the minimum
    const six = validationPartsNote([
      { ...s.validation[0], parts: G1_PARTS.map((key) => ({ ...s.validation[0].parts![1], key })) },
      {
        ...s.validation[1],
        groups: (['two-way', 'three or more'] as const).map((key) => ({
          ...s.validation[0].parts![1],
          key,
        })),
      },
    ]);
    expect(six.checked).toBe(6);
    expect(six.perWeekLow).toBeCloseTo(1.911, 3);
    // a report with no split says nothing of parts
    const before = rangeSection(
      ds.map((d) => ({ ...d, realLossBb: d.realLossChipsInBb!, realLossChipsInBb: undefined }))
    );
    expect(validationPartsNote(before.validation).split).toBe(false);
    expect(renderRangeSection(before).join('\n')).not.toContain('Parts checked today');
  });

  it('the whole-G1 keys keep their meaning, and a report written before the parts is read as before', () => {
    const ds = [...right(PC, 90, 10, 8), ...wrong(HT, 90, 0.2, 1.5)];
    const g1 = g1Of(ds);
    // every key the report carried for G1 before is still there, for the whole group
    for (const k of [
      'verdict',
      'all',
      'topPerson',
      'excludingTopPerson',
      'truth',
      'coverage',
      'showdownOnly',
      'bySpot',
      'bySpotSmall',
    ])
      expect(g1).toHaveProperty(k);
    expect(g1.coverage).toMatchObject({ rangeGraded: 180, onTruth: 180 });
    expect(g1.bySpot!.map((r) => [r.key, r.check.n])).toEqual([
      ["Hold'em, tournament, flop", 90],
      ['PLO, cash, flop', 90],
    ]);
    // the whole-group verdict is the one bar on all 180, exactly as before the parts
    const whole = g1.all.v1 && g1.all.v2 && g1.excludingTopPerson!.v1 && g1.excludingTopPerson!.v2;
    expect(g1.verdict).toBe(whole ? 'PASS' : 'FAIL');
    // without the chips-in truth (or in a saved report from before) there are no parts, and
    // the group is graded by its verdict
    const old = g1Of(
      ds.map((d) => ({ ...d, realLossBb: d.realLossChipsInBb!, realLossChipsInBb: undefined }))
    );
    expect(old.parts).toBeUndefined();
    expect(old.partsVerdict).toBeUndefined();
    expect(gradedG1Parts([old])).toBeNull();
    expect(rangeGroupGraded(old)).toBe(old.verdict === 'PASS');
    expect(rangeGroupGraded({ verdict: 'PASS' })).toBe(true);
    expect(rangeGroupGraded({ verdict: 'FAIL' })).toBe(false);
    expect(rangeGroupGraded({ verdict: 'PASS', parts: [], partsVerdict: 'FAIL' })).toBe(false);
    expect(rangeGroupGraded({ verdict: 'FAIL', parts: [], partsVerdict: 'PASS' })).toBe(true);
    expect(rangeGroupGraded(undefined)).toBe(false);
    // and its rows hold every decision, as before
    const s = rangeSection(
      ds.map((d) => ({ ...d, realLossBb: d.realLossChipsInBb!, realLossChipsInBb: undefined }))
    );
    expect(s.rollupG1.reduce((t, r) => t + r.n, 0)).toBe(180);
  });

  it('a check on fewer than 10 decisions keeps its real-card figures out of the report', () => {
    expect(TRUTH_SPLIT_MIN_N).toBe(10);
    // PLO tournament: 6 decisions, each 77.77 bb on the real cards. Hold'em cash: 90
    // decisions, 85 of them against bob, so the person-excluded check holds 5 (each 55.55).
    const hc = xs(90).map((x, i) =>
      i < 5 ? at(HC, i, 55.55, 55.55, 'ann') : at(HC, i, x + wobble(i) * 0.3, x, 'bob')
    );
    const ds = [
      ...right(HT, 90, 0.2, 0.1),
      ...hc,
      ...Array.from({ length: 6 }, (_, i) => at(PT, i, 77.77, 77.77)),
    ];
    const s = rangeSection(ds);
    const [cash, , , plot] = s.validation[0].parts!;
    expect(plot).toMatchObject({ key: 'PLO tournament', decisions: 6, verdict: 'INCONCLUSIVE' });
    expect(plot.all).toMatchObject({
      n: 6,
      withheld: true,
      meanReal: 0,
      meanRange: 0,
      diff: 0,
      meanAbsReal: 0,
      seDiff: null,
      signAgreement: null,
    });
    expect(cash.all.withheld).toBeUndefined();
    expect(cash.excludingTopPerson).toMatchObject({ n: 5, withheld: true, meanReal: 0, diff: 0 });
    const json = JSON.stringify(s.validation[0].parts);
    expect(json).not.toContain('77.7');
    expect(json).not.toContain('55.5');
    const md = renderRangeSection(s).join('\n');
    expect(md).toContain(
      '| G1 postflop + preflop_closing, PLO tournament ALONE (decides) | 6 | under 10: not shown | - |'
    );
    expect(md).toMatch(
      /\| G1 postflop \+ preflop_closing, Hold'em cash ALONE \(decides\) \| 90 \|.*\| 5, under 10: not shown, (pass|fail), (pass|fail) \|/
    );
    const rows = md.split('\n').filter((l) => l.includes('ALONE (decides)'));
    expect(rows.join('\n')).not.toMatch(/77\.7|55\.5/);
    expect(md).not.toMatch(/PLO tournament is NOT GRADED[^\n]*77\.7/);
  });

  it('nothing of the stored cards leaves a part: no card, no hand id, no user id, no per-decision number', () => {
    const report = buildReport({
      command: 'test',
      startMs: Date.parse('2026-11-20T19:30:00Z'),
      endMs: Date.parse('2026-11-20T21:00:00Z'),
      hands: [riverHand({ shown: null, chipsin_cards: { p: ['6d', '6c', 'Kh', 'Qh'] } })],
      equity: insuranceEquity,
      rangeGrade: true,
      rangeDraws: DRAWS,
    });
    const g1 = report.range!.validation[0];
    expect(g1.parts!.map((p) => [p.key, p.decisions, p.all.n])).toEqual([
      ["Hold'em cash", 0, 0],
      ["Hold'em tournament", 0, 0],
      ['PLO cash', 2, 2],
      ['PLO tournament', 0, 0],
    ]);
    // two decisions: under the floor, so no real-card figure of them is in the part
    expect(g1.parts![2].all).toMatchObject({ n: 2, withheld: true, meanReal: 0, diff: 0 });
    const allowed = new Set([
      'key',
      'decisions',
      'all',
      'topPerson',
      'excludingTopPerson',
      'verdict',
      'n',
      'nSign',
      'signAgreement',
      'meanRange',
      'meanReal',
      'diff',
      'seDiff',
      'meanAbsReal',
      'v1',
      'v2',
      'withheld',
    ]);
    const keys = new Set<string>();
    JSON.stringify(g1.parts, (k, v) => {
      if (k && !/^\d+$/.test(k)) keys.add(k);
      return v;
    });
    for (const k of keys) expect(allowed.has(k)).toBe(true);
    const json = JSON.stringify(report);
    const md = renderMarkdown(report, null, null);
    for (const text of [json, md]) {
      expect(text).not.toMatch(
        /chipsin_cards|allin_cards|realLossChipsInBb|realLossBb|chipsInMiss/
      );
      expect(text).not.toMatch(/\b(6d|6c|Kh|Qh)\b/);
      expect(text).not.toMatch(/\bh1\b/);
      expect(text).not.toMatch(/"uid"/);
    }
  });
});

describe('range grade in the report', () => {
  const input = {
    command: 'test',
    startMs: Date.parse('2026-11-20T19:00:00Z'),
    endMs: Date.parse('2026-11-20T21:00:00Z'),
    hands: [riverHand()],
    equity: insuranceEquity,
  };
  it('leaves the real-card sections unchanged and adds its own section only when asked', () => {
    const plain = buildReport(input);
    const withRange = buildReport({ ...input, rangeGrade: true, rangeDraws: DRAWS });
    expect('range' in plain).toBe(false);
    expect(withRange.sections).toEqual(plain.sections);
    const mdPlain = renderMarkdown(plain, null, null);
    const md = renderMarkdown(withRange, null, null);
    expect(md.startsWith(mdPlain.trimEnd())).toBe(true);
    expect(md).toContain('## Range grade');
    expect(md).toContain('INCONCLUSIVE');
    // aggregates only: no hand id, no card
    expect(md).not.toMatch(/\bh1\b/);
    expect(md).not.toMatch(/\b(6d|Kh|Qh|Ah|Kd|Ac|Tc)\b/);
    expect(JSON.stringify(withRange.range)).not.toMatch(/"h1"|6d|Kh/);
  });
});
