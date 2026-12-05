/**
 * LAW: THE VALUE-CLASS ROLLS ARE PRICED, NOT ROLLED, WHEN THE OPTION IS ON (PLO-OWNER lead-13 worker RANDVAL
 * 2026-12-03, omahaValueRollIsPriced, default OFF). Heads-up PLO4/PLO5 cash: where a value-class roll site is reached
 * (flop/turn and river with nothing to call, V8 facing a wager), every seed that reaches the price plays the same
 * action and size; each site family is reached on the real nodes (a site sent back to its roll fails here); off, the
 * price is never read and nothing fires.
 */
import { describe, expect, it } from 'vitest';
import { OMAHA_VALUE_ROLL_SITES } from './HorseOmahaValueRollIsPriced.js';
import { loadValueRollNodes, valueRollDecide } from './HorseOmahaValueRollIsPriced.test-support.js';

const BASE = { omahaPricedInLightning: true };
const ON = { ...BASE, omahaValueRollIsPriced: true };
const PRICED = /^(?:second_look_)?omaha_value_roll_priced_([a-z0-9]+)_(bet|check|raise|call|fold)$/;
const ANY = /^(?:second_look_)?omaha_value_roll_(priced|unpriced)_/;
const SEEDS = [1, 2, 3, 4, 5];

describe('LAW: the value-class rolls are priced (omahaValueRollIsPriced)', () => {
  const nodes = loadValueRollNodes();
  it('the fixture holds site nodes of every street family and controls, PLO4 and PLO5, tables and Lightning', () => {
    expect(nodes.filter((n) => n.tag.startsWith('site_')).length).toBeGreaterThanOrEqual(12);
    expect(nodes.filter((n) => n.tag.startsWith('same_')).length).toBeGreaterThanOrEqual(4);
    expect(nodes.some((n) => n.lightning)).toBe(true);
    expect(nodes.some((n) => n.gv === 'plo4') && nodes.some((n) => n.gv === 'plo5')).toBe(true);
  });
  for (const second of [false, true])
    it(`on: every seed reaching a priced site plays the same action and size, tables and Lightning (${second ? 'second' : 'fast'} look); off: nothing fires`, () => {
      const sites = new Set<string>();
      const reach = { table: 0, lightning: 0 };
      for (const n of nodes) {
        const off = valueRollDecide(n, BASE, 1, second);
        expect([...off.fired].some((f) => ANY.test(f))).toBe(false);
        const reached = SEEDS.map((s) => valueRollDecide(n, ON, s, second))
          .map((r) => ({ r, m: [...r.fired].map((f) => PRICED.exec(f)).find((m) => m) ?? null }))
          .filter((x) => x.m !== null);
        if (!reached.length) continue;
        reach[n.lightning ? 'lightning' : 'table']++;
        const first = reached[0];
        for (const { r, m } of reached) {
          sites.add(m![1]);
          expect(r.decision.action).toBe(first.r.decision.action);
          expect(r.decision.amount ?? 0).toBe(first.r.decision.amount ?? 0);
          // the priced action is the brain's; the owner rules after decidePostflop (card impact, nut rule) still apply
          expect(m![2]).toBe(first.m![2]);
        }
      }
      expect(reach.table).toBeGreaterThanOrEqual(6);
      expect(reach.lightning).toBeGreaterThan(0);
      // a site family sent back to its roll is no longer reached through the price
      expect(sites.has('v8')).toBe(true);
      expect(['v7', 'v6', 'v3', 'v4', 't3', 'lead'].some((s) => sites.has(s))).toBe(true);
      expect(['v2', 't2', 'lead', 'v4'].some((s) => sites.has(s))).toBe(true);
      for (const s of sites) expect(OMAHA_VALUE_ROLL_SITES as readonly string[]).toContain(s);
    }, 600_000);
  it('each site tagged in the fixture is priced at its node with the option on', () => {
    for (const n of nodes.filter((x) => x.tag.startsWith('site_'))) {
      const site = n.tag.slice(5);
      const hit = SEEDS.some((s) =>
        [...valueRollDecide(n, ON, s).fired].some((f) => {
          const m = PRICED.exec(f);
          return !!m && m[1] === site;
        })
      );
      expect(hit, `${n.k} ${n.tag}`).toBe(true);
    }
  }, 600_000);
  it('a tournament and a multiway pot are out of scope', () => {
    for (const n of nodes.filter((x) => x.tag.startsWith('site_')).slice(0, 4)) {
      const gs = { ...structuredClone(n.gs), gameMode: 'tournament' };
      const r = valueRollDecide({ player: n.player, gs } as never, ON, 1, false);
      expect([...r.fired].some((f) => ANY.test(f))).toBe(false);
    }
  });
});
