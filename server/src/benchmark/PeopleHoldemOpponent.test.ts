import { describe, expect, it } from 'vitest';
import { gradeProbe, type GradeSeatPolicyFactory } from './HorseGradeHarness.js';
import {
  gradePeopleHoldemPolicy,
  peopleHoldemRate,
  type PeopleHoldemPolicyOptions,
} from './PeopleHoldemOpponent.js';
import { PEOPLE_HOLDEM_FREQUENCIES_V1 as T } from './PeopleHoldemFrequencies.v1.js';

process.env.EQUITY_GOVERNOR = 'off';

type Seen = Parameters<NonNullable<PeopleHoldemPolicyOptions['onDecision']>>[0];
const run = (seats: number, deals: number, seed: number, onDecision?: (e: Seen) => void) =>
  gradeProbe({
    variant: 'nlh',
    seats,
    stackBB: 100,
    deals,
    seed,
    base: {},
    on: {},
    noop: false,
    policy: gradePeopleHoldemPolicy({ onDecision }),
  });

describe("the people opponent's table (PeopleHoldemFrequencies.v1)", () => {
  it('records where it came from, so it can be measured again', () => {
    expect(T.version).toBe('people-holdem-v1-20261201');
    expect(T.source.windowStartUtc < T.source.windowEndUtc).toBe(true);
    expect(T.source.hands).toBeGreaterThan(10_000);
    expect(T.source.people).toBeGreaterThan(50);
    expect(T.source.ratesQuery).toMatch(/^scripts\/sql\/.+\.sql$/);
    expect(T.source.sizesQuery).toMatch(/^scripts\/sql\/.+\.sql$/);
  });
  it('every cell is counts that add up: people and the top person within n, folds plus wagers within n', () => {
    const keys = Object.keys(T.cells);
    expect(keys.length).toBeGreaterThan(100);
    for (const k of keys) {
      const [n, people, top, folds, raises] = T.cells[k]!;
      expect(n, k).toBeGreaterThan(0);
      expect(people, k).toBeLessThanOrEqual(n);
      expect(top, k).toBeLessThanOrEqual(n);
      expect(folds + raises, k).toBeLessThanOrEqual(n);
      // a spot with a free check has no folds
      if (k.startsWith('unbet.') || k.startsWith('pre_option.')) expect(folds, k).toBe(0);
    }
    for (const [k, s] of Object.entries(T.sizes)) {
      expect(s.q.length, k).toBe(20);
      expect(
        [...s.q].sort((a, b) => a - b),
        k
      ).toEqual([...s.q]);
      expect(s.n, k).toBeGreaterThanOrEqual(T.minCellN);
    }
  });
  it('a level is the sum of the levels below it', () => {
    const sum = (prefix: string, parts: number) =>
      Object.keys(T.cells)
        .filter((k) => k.startsWith(prefix + '.') && k.split('.').length === parts)
        .reduce((n, k) => n + T.cells[k]![0], 0);
    for (const st of ['flop', 'turn', 'river']) {
      expect(sum(`unbet.${st}`, 3)).toBe(T.cells[`unbet.${st}`]![0]);
      expect(sum(`unbet.${st}`, 5)).toBe(T.cells[`unbet.${st}`]![0]);
      expect(sum(`face_bet.${st}`, 4)).toBe(T.cells[`face_bet.${st}`]![0]);
    }
  });
  it('a measured cell answers for itself; a thin cell (under 30 decisions) is answered by the next wider level', () => {
    const own = peopleHoldemRate('face_bet', 'flop', ['large', 'hu']);
    expect(own.fellBack).toBe(false);
    expect(own.n).toBe(190);
    expect(own.fold).toBeCloseTo(118 / 190, 10);
    // river, small bet, multiway: 16 decisions -> the river small-bet figure of every table size (129)
    const thin = peopleHoldemRate('face_bet', 'river', ['small', 'mw']);
    expect(T.cells['face_bet.river.small.mw']![0]).toBeLessThan(T.minCellN);
    expect(thin.fellBack).toBe(true);
    expect(thin.key).toBe('face_bet.river.small');
    expect(thin.n).toBe(129);
    // facing a raise on the river multiway: 3 decisions -> the river's pooled figure
    expect(peopleHoldemRate('face_raise', 'river', ['mw']).key).toBe('face_raise.river');
    // heads-up big blind option: 7 decisions -> pooled
    expect(peopleHoldemRate('pre_option', 'preflop', ['hu']).key).toBe('pre_option.preflop');
    // no cell is ever played on fewer than minCellN decisions
    for (const k of Object.keys(T.cells)) {
      const [fam, st, ...keys] = k.split('.');
      expect(peopleHoldemRate(fam as never, st!, keys).n, k).toBeGreaterThanOrEqual(T.minCellN);
    }
  });
});

describe('the people opponent plays (probe people nlh)', () => {
  it('is the same hand for hand on one seed and different on another', async () => {
    const log = (into: string[]) => (e: Seen) =>
      void into.push(`${e.rate.asked}:${e.action}:${e.amount ?? ''}`);
    const a: string[] = [];
    const b: string[] = [];
    const c: string[] = [];
    const ra = await run(2, 120, 7, log(a));
    const rb = await run(2, 120, 7, log(b));
    const rc = await run(2, 120, 8, log(c));
    expect(a.length).toBeGreaterThan(200);
    expect(b).toEqual(a);
    expect(rb).toEqual(ra);
    expect(c).not.toEqual(a);
    expect(rc.horsesOn).not.toEqual(ra.horsesOn);
  }, 240_000);

  it('never offers an illegal action, heads-up and six-handed, and an option that is off changes nothing', async () => {
    for (const seats of [2, 6]) {
      let decisions = 0;
      const bad: string[] = [];
      const r = await run(seats, seats === 2 ? 500 : 250, 20261201, (e) => {
        decisions++;
        const s = e.seat;
        const why =
          !s.legalActions.includes(e.action) && !(e.action === 'call' && s.toCall <= 0)
            ? 'not offered'
            : (e.action === 'bet' || e.action === 'raise') &&
                (s.minRaiseTo === null ||
                  s.maxRaiseTo === null ||
                  e.amount === undefined ||
                  e.amount < s.minRaiseTo - 1e-6 ||
                  e.amount > s.maxRaiseTo + 1e-6)
              ? 'amount outside the legal range'
              : e.action === 'fold' && s.toCall <= 0
                ? 'folded a free check'
                : null;
        if (why) bad.push(`${e.rate.asked} ${e.action} ${e.amount ?? ''}: ${why}`);
      });
      expect(bad).toEqual([]);
      expect(decisions).toBeGreaterThan(300);
      expect(r.illegal).toBe(0);
      expect(r.truncated).toBe(0);
      // ON = {} is a no-op: the forked arms play the same hands against this seat
      expect(r.on.divergent).toBe(0);
      expect(r.on.mean).toBe(0);
    }
  }, 480_000);

  it("reproduces people's measured frequencies in every cell it plays often", async () => {
    const tally = new Map<
      string,
      { n: number; fold: number; raise: number; target: [number, number] }
    >();
    const note = (e: Seen) => {
      const t = tally.get(e.rate.key) ?? {
        n: 0,
        fold: 0,
        raise: 0,
        target: [e.rate.fold, e.rate.raise] as [number, number],
      };
      t.n++;
      if (e.action === 'fold') t.fold++;
      // an all-in that only calls is a call
      const wager =
        e.action === 'bet' ||
        e.action === 'raise' ||
        (e.action === 'all_in' && e.seat.stack > e.seat.toCall);
      if (wager) t.raise++;
      tally.set(e.rate.key, t);
    };
    await run(2, 1500, 11, note);
    await run(6, 700, 12, note);
    const often = [...tally].filter(([, t]) => t.n >= 150);
    // preflop and postflop, facing and unbet cells are all exercised
    expect(often.length).toBeGreaterThanOrEqual(6);
    expect(often.some(([k]) => k.startsWith('pre_first_in.'))).toBe(true);
    expect(often.some(([k]) => k.startsWith('pre_face_open.'))).toBe(true);
    expect(often.some(([k]) => k.startsWith('unbet.'))).toBe(true);
    const off: string[] = [];
    for (const [k, t] of often) {
      // three binomial standard errors of the played share plus two points for the warm-up and ties
      const tol = (p: number) => 0.02 + 3 * Math.sqrt((p * (1 - p)) / t.n);
      if (Math.abs(t.fold / t.n - t.target[0]) > tol(t.target[0]))
        off.push(`${k} fold ${(t.fold / t.n).toFixed(3)} vs ${t.target[0].toFixed(3)} (n ${t.n})`);
      if (Math.abs(t.raise / t.n - t.target[1]) > tol(t.target[1]))
        off.push(
          `${k} wager ${(t.raise / t.n).toFixed(3)} vs ${t.target[1].toFixed(3)} (n ${t.n})`
        );
    }
    expect(off).toEqual([]);
  }, 600_000);

  it('refuses a game it was not measured on', () => {
    const policy = (gradePeopleHoldemPolicy() as GradeSeatPolicyFactory)({ state: {} } as never);
    expect(() => policy({ variant: 'plo4' } as never)).toThrow(/cannot play plo4/);
  });
});
