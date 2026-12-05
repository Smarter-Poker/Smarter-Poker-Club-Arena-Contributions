/**
 * LAW: THE V7 THIN-VALUE BET IS PRICED, NOT ROLLED, WHEN THE OPTION IS ON (PLO-OWNER lead-12 worker VALUE2
 * 2026-12-01, omahaThinValueBetIsPricedOnContinuingRange, default OFF). Heads-up PLO4/PLO5 cash, flop and turn,
 * nothing to call: the check and every legal size are priced (HorseOmahaThinValueContinuingRange.ts); the decision is
 * the price's on every seed (no roll), a bet is one of the priced sizes, never a raise; off, the price is never read.
 */
import { describe, expect, it } from 'vitest';
import {
  OMAHA_THIN_VALUE_K,
  OMAHA_THIN_VALUE_SIZES,
  omahaThinValueBand,
  omahaThinValueBoardOf,
  omahaThinValuePeopleResponse,
  omahaThinValuePool,
  omahaThinValuePrice,
  omahaThinValueRealization,
  type OmahaThinValueResponse,
} from './HorseOmahaThinValueContinuingRange.js';
import {
  OMAHA_THIN_VALUE_PEOPLE,
  OMAHA_THIN_VALUE_REALIZATION,
} from './HorseOmahaThinValueContinuingRange.data.js';
import {
  loadThinValueNodes,
  thinValueDecide,
} from './HorseOmahaThinValueContinuingRange.test-support.js';

const BASE = { omahaPricedInLightning: true };
const ON = { ...BASE, omahaThinValueBetIsPricedOnContinuingRange: true };
const RECEIPT = /^omaha_thin_value_priced_(bet|check)$/;
const C = (s: string) => ({
  rank: s[0],
  suit: ({ h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' } as Record<string, string>)[s[1]],
});
const cards = (s: string) => s.split(' ').map(C) as never;
const resp = (fold: number, raise: number, se = 0.01): OmahaThinValueResponse => ({
  fold,
  raise,
  foldSe: se,
  raiseSe: se,
  nOwn: 0,
  nPeople: 100,
});

describe('LAW: the V7 thin-value bet is priced on the continuing range', () => {
  it('the people cells are answers of people with each parent at least as deep as its board cells', () => {
    for (const [k, v] of Object.entries(OMAHA_THIN_VALUE_PEOPLE)) {
      expect(v.every((x) => Number.isInteger(x) && x >= 0)).toBe(true);
      const [g, st, bd, band] = k.split('|');
      if (bd === '*') continue;
      const parent = OMAHA_THIN_VALUE_PEOPLE[`${g}|${st}|*|${band}`];
      expect(parent).toBeDefined();
      expect(parent[0] + parent[1] + parent[2]).toBeGreaterThanOrEqual(v[0] + v[1] + v[2]);
    }
    for (const [k, [n, r, se]] of Object.entries(OMAHA_THIN_VALUE_REALIZATION)) {
      expect(k).toMatch(/^[xfcr]\|plo[45]\|(flop|turn)\|(ip|oop|\*)\|\*$/);
      expect(n).toBeGreaterThan(0);
      expect(r).toBeGreaterThan(0);
      expect(se).toBeGreaterThan(0);
    }
  });
  it('an empty cell is the parent and an empty parent the equilibrium anchor', () => {
    const fake = omahaThinValuePeopleResponse('plo9', 'flop', 'low', 0.5);
    expect(fake.n).toBe(0);
    expect(fake.fold).toBeCloseTo(0.5 / 1.5, 6);
    const cell = omahaThinValuePeopleResponse('plo5', 'flop', 'high', 0.5);
    const [f, c, r] = OMAHA_THIN_VALUE_PEOPLE['plo5|flop|high|m'];
    expect(cell.n).toBe(f + c + r);
    const w = cell.n / (cell.n + OMAHA_THIN_VALUE_K);
    expect(Math.abs(cell.fold - f / (f + c + r))).toBeLessThanOrEqual(1 - w + 1e-9);
    expect(omahaThinValueBand(0.33)).toBe('s');
    expect(omahaThinValueBand(0.5)).toBe('m');
    expect(omahaThinValueBand(1)).toBe('l');
    expect(omahaThinValueBoardOf(cards('9s 7d 2c'))).toBe('low');
    expect(omahaThinValueBoardOf(cards('Js 7d 2c'))).toBe('mid');
    expect(omahaThinValueBoardOf(cards('Ks 7d 2c'))).toBe('high');
  });
  it('the pool ranks holdings strongest first and is the same for the same cards', () => {
    const a = omahaThinValuePool(cards('Kh Qd 9c 8s 3h'), cards('Ks 7d 2c'), [])!;
    const b = omahaThinValuePool(cards('Kh Qd 9c 8s 3h'), cards('Ks 7d 2c'), [])!;
    expect(a.eq).toEqual(b.eq);
    const n = a.eq.length;
    const top = a.eq.slice(0, Math.floor(n / 5)).reduce((x, y) => x + y, 0) / Math.floor(n / 5);
    const bottom = a.eq.slice(n - Math.floor(n / 5)).reduce((x, y) => x + y, 0) / Math.floor(n / 5);
    expect(top).toBeLessThan(bottom);
    expect(omahaThinValuePool(cards('Kh Qd'), cards('Ks 7d 2c'), [])).toBeNull();
  });
  it('the price bets into folds, checks into raises, and checks when the cells cannot tell', () => {
    const pool = omahaThinValuePool(cards('Kh Qd 9c 8s 3h'), cards('Ks 7d 2c'), [])!;
    const R = omahaThinValueRealization('plo5', 'flop', false);
    const spot = { pot: 10, stack: 100, sizes: OMAHA_THIN_VALUE_SIZES };
    expect(omahaThinValuePrice(pool, spot, () => resp(0.8, 0.02), R)!.pick.frac).toBeGreaterThan(0);
    expect(omahaThinValuePrice(pool, spot, () => resp(0.02, 0.6), R)!.pick.frac).toBe(0);
    expect(omahaThinValuePrice(pool, spot, () => resp(0.5, 0.05, 0.5), R)!.pick.frac).toBe(0);
    for (const row of omahaThinValuePrice(pool, spot, () => resp(0.3, 0.1), R)!.rows)
      expect(row.wager).toBeLessThanOrEqual(spot.pot + 1e-9);
  });
  const nodes = loadThinValueNodes();
  it('the fixture holds changed nodes both ways and controls, PLO4 and PLO5, tables and Lightning', () => {
    expect(nodes.filter((n) => n.tag === 'changed_check_bet').length).toBeGreaterThanOrEqual(3);
    expect(nodes.filter((n) => n.tag === 'changed_bet_check').length).toBeGreaterThanOrEqual(3);
    expect(nodes.filter((n) => n.tag.startsWith('same_')).length).toBeGreaterThanOrEqual(6);
    expect(nodes.some((n) => n.lightning)).toBe(true);
    expect(nodes.some((n) => n.gv === 'plo4') && nodes.some((n) => n.gv === 'plo5')).toBe(true);
  });
  for (const second of [false, true])
    it(`on: the price decides on every seed, tables and Lightning (${second ? 'second' : 'fast'} look); off: never read`, () => {
      const reach = { table: 0, lightning: 0 };
      let differs = 0;
      for (const n of nodes) {
        const off = thinValueDecide(n, BASE, 1, second);
        expect([...off.fired].some((f) => RECEIPT.test(f))).toBe(false);
        const runs = [1, 2, 3, 4, 5].map((s) => thinValueDecide(n, ON, s, second));
        // the site is reached or not by the draws upstream of it; where it is reached, no roll: every seed that
        // reaches the price plays the same priced action and size
        const reached = runs
          .map((r) => ({ r, f: [...r.fired].find((f) => RECEIPT.test(f)) ?? null }))
          .filter((x) => x.f !== null);
        if (!reached.length) continue;
        reach[n.lightning ? 'lightning' : 'table']++;
        const first = reached[0];
        for (const { r, f } of reached) {
          expect(f).toBe(first.f);
          expect(r.decision.action).toBe(first.r.decision.action);
          expect(r.decision.amount ?? 0).toBe(first.r.decision.amount ?? 0);
          if (f === 'omaha_thin_value_priced_check') expect(r.decision.action).toBe('check');
          else expect(['bet', 'all_in']).toContain(r.decision.action);
          expect(r.decision.action).not.toBe('raise');
        }
        for (const s of [1, 2, 3, 4, 5])
          if (thinValueDecide(n, BASE, s, second).decision.action !== first.r.decision.action) {
            differs++;
            break;
          }
      }
      expect(reach.table).toBeGreaterThanOrEqual(6);
      expect(reach.lightning).toBeGreaterThan(0);
      expect(differs).toBeGreaterThan(0);
    }, 300_000);
  it('hand #61790717 (PLO5 4-bet pot, flop, Horse in position, nothing to call): with L4 and F on, the thin-value roll was the last random draw deciding it; with the option on it is the price', () => {
    const n = nodes.find((x) => x.tag === 'hand_61790717')!;
    expect(n).toBeTruthy();
    const LF = { omahaFlopTurnBluffIsLinePriced: true, omahaFlopTurnBluffRollIsPriced: true };
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const off = seeds.map((s) => thinValueDecide(n, { ...BASE, ...LF }, s).decision);
    // off: the seeds split between a check and bets of rolled sizes
    expect(new Set(off.map((d) => `${d.action}:${d.amount ?? 0}`)).size).toBeGreaterThan(2);
    const on = seeds.map((s) => thinValueDecide(n, { ...ON, ...LF }, s));
    const reached = on.filter((r) => [...r.fired].some((f) => RECEIPT.test(f)));
    expect(reached.length).toBeGreaterThanOrEqual(6);
    for (const r of reached) {
      expect(r.decision.action).toBe(reached[0].decision.action);
      expect(r.decision.amount ?? 0).toBe(reached[0].decision.amount ?? 0);
    }
  }, 120_000);
  it('a tournament and a multiway pot are out of scope', () => {
    const n = nodes.find((x) => !x.lightning)!;
    const gs = { ...structuredClone(n.gs), gameMode: 'tournament' };
    const r = thinValueDecide({ player: n.player, gs } as never, ON, 1, false);
    expect([...r.fired].some((f) => RECEIPT.test(f))).toBe(false);
  });
});
