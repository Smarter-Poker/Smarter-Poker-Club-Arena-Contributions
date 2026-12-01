/**
 * LAW: EVERY OMAHA RAISE PRICE FOLDS THE ANSWERER WITH PEOPLE'S MEASURED FOLD TO A RAISE WHEN THE OPTION IS ON
 * (PLO-OWNER lead-12 lane value 2026-12-01, omahaRaiseFoldIsPeopleMeasured, default OFF).
 */
import { describe, expect, it } from 'vitest';
import {
  OMAHA_PEOPLE_RAISE_FOLD_K,
  omahaPeopleRaiseFold,
  omahaRaisePotTypeOf,
} from './HorseOmahaPeopleRaiseFold.js';
import { OMAHA_PEOPLE_RAISE_FOLD_CELLS } from './HorseOmahaPeopleRaiseFold.data.js';
import { omahaFlopRaisePrice, omahaFlopRaisePricedRule } from './HorseOmahaFlopRaisePriced.js';
import {
  loadPeopleRaiseFoldNodes,
  peopleRaiseFoldDecide,
} from './HorseOmahaPeopleRaiseFold.test-support.js';

const LIVE = {
  omahaFlopRaiseIsPriced: true,
  omahaTurnRiverRaiseIsPriced: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaNoDrawRaiseOutOfPosition: true,
  omahaFacingBetEv: true,
};
const ON = { ...LIVE, omahaRaiseFoldIsPeopleMeasured: true };
const RECEIPT = /^omaha_raise_fold_people_measured_(flop|turn_river|sampled)$/;

describe('LAW: people-measured fold to a raise', () => {
  it('the table is people answers only, with parents at least as deep as their children', () => {
    for (const [k, [n, f]] of Object.entries(OMAHA_PEOPLE_RAISE_FOLD_CELLS)) {
      expect(f).toBeLessThanOrEqual(n);
      const parent = k.split('|').slice(0, -1).join('|');
      if (parent.split('|').length >= 2)
        expect(OMAHA_PEOPLE_RAISE_FOLD_CELLS[parent][0]).toBeGreaterThanOrEqual(n);
    }
  });
  it('the shrinkage runs his cell toward its parents and the root toward the equilibrium share', () => {
    const base = {
      variant: 'plo5',
      street: 'river' as const,
      multiway: false,
      potType: 'S' as const,
      sizeShare: 1,
      allIn: false,
      answererInPosition: true,
    };
    const lo = omahaPeopleRaiseFold({ ...base, equilibrium: 0.1 })!;
    const hi = omahaPeopleRaiseFold({ ...base, equilibrium: 0.6 })!;
    expect(hi.fold).toBeGreaterThan(lo.fold);
    const root = OMAHA_PEOPLE_RAISE_FOLD_CELLS['plo5|river'];
    expect(Math.abs(hi.fold - lo.fold)).toBeLessThan(
      0.5 * (OMAHA_PEOPLE_RAISE_FOLD_K / (root[0] + OMAHA_PEOPLE_RAISE_FOLD_K)) + 1e-9
    );
    expect(omahaPeopleRaiseFold({ ...base, variant: 'nlh', equilibrium: 0.3 })).toBeNull();
    expect(omahaRaisePotTypeOf(0)).toBe('L');
    expect(omahaRaisePotTypeOf(1)).toBe('S');
    expect(omahaRaisePotTypeOf(3)).toBe('R');
  });
  it('the flop raise price reads the fold it is given and keeps the equilibrium without one', () => {
    const bins = {
      eq: [0.9, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1],
      mass: [0.1, 0.1, 0.1, 0.1, 0.1, 0.2, 0.2, 0.1],
      matchups: 400,
    };
    const hist = [0.2, 0.2, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1];
    const spot = { pot: 100, toCall: 50, heroIn: 0, hisIn: 50 };
    const off = omahaFlopRaisePrice(hist, bins, spot, [200], 1000, 0.85, 0)!;
    const on = omahaFlopRaisePrice(hist, bins, spot, [200], 1000, 0.85, 0, () => 0.5)!;
    const r0 = off.rows.find((r) => r.action === 'raise')!;
    const r1 = on.rows.find((r) => r.action === 'raise')!;
    expect(r0.fold).toBeCloseTo(150 / (100 + 200 + 150), 6);
    expect(r1.fold).toBe(0.5);
    expect(r1.ev).not.toBeCloseTo(r0.ev, 3);
  });
  const nodes = loadPeopleRaiseFoldNodes();
  it('the fixture holds changed nodes and controls on tables and Lightning', () => {
    expect(nodes.filter((n) => n.tag.startsWith('changed_')).length).toBeGreaterThanOrEqual(3);
    expect(nodes.some((n) => n.lightning)).toBe(true);
    expect(nodes.filter((n) => n.street === 'river').length).toBeGreaterThanOrEqual(8);
  });
  it('on real flop nodes the probe raise is folded at the people cell with the option, at the equilibrium without', () => {
    let seen = 0;
    for (const n of nodes.filter((x) => x.street === 'flop')) {
      const pot = n.gs.pot;
      const toCall = (n.gs.currentBet ?? 0) - (n.player.bet ?? 0);
      const probe = {
        action: 'raise' as const,
        amount: (n.player.bet ?? 0) + toCall + pot + toCall,
        thinkTime: 0,
      };
      const a = omahaFlopRaisePricedRule(probe, n.player, n.gs, true, 0, 0.8, (d) => d, null, null);
      const b = omahaFlopRaisePricedRule(probe, n.player, n.gs, true, 0, 0.8, (d) => d, null, {
        heroActsLast: false,
      });
      if (!a.verdict || !b.verdict) continue;
      seen++;
      const fa = a.verdict.rows.filter((r) => r.action === 'raise').map((r) => r.fold);
      const fb = b.verdict.rows.filter((r) => r.action === 'raise').map((r) => r.fold);
      expect(fb).not.toEqual(fa);
    }
    expect(seen).toBeGreaterThanOrEqual(3);
  });
  for (const second of [false, true])
    it(`the engine reaches the people leg on tables and Lightning (${second ? 'second' : 'fast'} look); off it never does`, () => {
      const reach = { table: 0, lightning: 0 };
      for (const n of nodes) {
        const on = peopleRaiseFoldDecide(n, ON, 1, second);
        const off = peopleRaiseFoldDecide(n, LIVE, 1, second);
        expect([...off.fired].some((f) => RECEIPT.test(f))).toBe(false);
        if ([...on.fired].some((f) => RECEIPT.test(f)))
          reach[n.lightning ? 'lightning' : 'table']++;
      }
      expect(reach.table).toBeGreaterThan(0);
      expect(reach.lightning).toBeGreaterThan(0);
    }, 300_000);
  it('a tournament is out of scope', () => {
    const n = nodes.find((x) => x.street === 'river')!;
    const gs = { ...structuredClone(n.gs), gameMode: 'tournament' };
    const r = peopleRaiseFoldDecide({ player: n.player, gs } as never, ON, 1, false);
    expect([...r.fired].some((f) => RECEIPT.test(f))).toBe(false);
  });
});
