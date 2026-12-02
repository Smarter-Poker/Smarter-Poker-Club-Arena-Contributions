import { describe, expect, it } from 'vitest';
import {
  RANGE_GRADE,
  buildReport,
  gradeHand,
  gradedG2Groups,
  parseCards,
  priceSpot,
  rangeActionWeight,
  rangeGradeHand,
  rangeSection,
  renderMarkdown,
  renderRangeSection,
  validateRangeGrade,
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

  it('only G2 carries it: a postflop decision never reads the stored chips-in cards', () => {
    const r = rangeOf(riverHand({ shown: null, chipsin_cards: { p: ['6d', '6c', 'Kh', 'Qh'] } }));
    expect(r.map((d) => d.family)).toEqual(['postflop', 'postflop']);
    expect(r.every((d) => !('realLossChipsInBb' in d))).toBe(true);
    expect(r.map((d) => d.realLossBb)).toEqual([null, null]);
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

  it('G1 is never judged on the chips-in truth, even if a decision carried one', () => {
    const g1 = validateRangeGrade(
      reals.map((x, i) => ({ ...dec2(i, x * 0.95 + 0.1, x, x - 8), family: 'postflop' as const }))
    )[0];
    expect(g1).toMatchObject({ truth: 'showdown', verdict: 'PASS' });
    expect(g1.showdownOnly).toBeUndefined();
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
