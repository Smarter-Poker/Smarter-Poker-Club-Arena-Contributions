/**
 * LAW: THE PERSONA AND PLAN ROLLS ARE PRICED (PLO-OWNER lead-12 lane random 2026-12-01; owner order Nov 29 "IN
 * QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM"; omahaBarrelPlanRollIsPriced, default OFF). On 111 real PLO4/PLO5 cash
 * decisions, tables and Lightning (the deciding Horse's own cards only), in the fast look and the second look:
 * - off (absent or false): no option receipt and the decision is the same;
 * - omahaBarrelPlanRollIsPriced, heads-up turn: the drawn barrel plan no longer decides (the decision with a planned
 *   barrel equals the decision with no plan, seed for seed: the continuation and give-up rolls are gone), while off it
 *   does on the same nodes; no V86 persona probe or nut combo-draw pump bet; the river is untouched (the river option's);
 * - facing a wager nothing changes;
 * - outside PLO4/PLO5 cash (a tournament) it is inert.
 * A return of any site to a roll fails these tests.
 */
import { describe, expect, it } from 'vitest';
import {
  barrelPlanRollDecide,
  decisionKey,
  isWager,
  loadBarrelPlanRollNodes,
} from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';
import {
  OMAHA_BARREL_PLAN_ROLL_SITES,
  OMAHA_BLUFF_ROLL_SITES,
  omahaBluffRollSiteIsOn,
} from './HorseOmahaBluffRollIsPriced.js';

const BASE = { omahaNoDrawRaiseOutOfPosition: true };
const B = { ...BASE, omahaBarrelPlanRollIsPriced: true };
const SEEDS = [1, 7, 42];
const LOOKS = [false, true];
const PROBE_BETS = /^(v86_range_cbet_or_probe|v86_plo_combo_draw_pump)$/;

describe('LAW: the persona and plan rolls are priced (PLO4/PLO5 cash)', () => {
  const nodes = loadBarrelPlanRollNodes();
  const r6 = nodes.filter((n) => n.tag === 'r6_cont' || n.tag === 'r6_giveup');
  const r6Turn = r6.filter((n) => n.street === 'turn');
  const r6River = r6.filter((n) => n.street === 'river');
  const r8 = nodes.filter((n) => n.tag.startsWith('r8_'));

  it('the fixture holds every site, both games, tables and Lightning', () => {
    expect(r6Turn.length).toBeGreaterThanOrEqual(15);
    expect(r8.length).toBeGreaterThanOrEqual(20);
    expect(nodes.some((n) => n.tag === 'r4')).toBe(true);
    expect(nodes.some((n) => n.tag === 'r5')).toBe(true);
    expect(new Set(nodes.map((n) => n.gv))).toEqual(new Set(['plo4', 'plo5']));
    expect(r6.some((n) => n.lightning) && r6.some((n) => !n.lightning)).toBe(true);
    expect(r8.some((n) => n.lightning) && r8.some((n) => !n.lightning)).toBe(true);
  });

  it('the site table: the option owns the persona and plan sites off the river, never the table or a river site', () => {
    for (const s of OMAHA_BLUFF_ROLL_SITES) {
      expect(omahaBluffRollSiteIsOn({ omahaBarrelPlanRollIsPriced: true }, s, 'turn')).toBe(
        OMAHA_BARREL_PLAN_ROLL_SITES.has(s)
      );
      if (
        s === 'barrel_plan' ||
        s === 'river_table' ||
        s === 'multiway_river_table' ||
        s === 'river_ladder'
      )
        expect(omahaBluffRollSiteIsOn({ omahaBarrelPlanRollIsPriced: true }, s, 'river')).toBe(
          false
        );
    }
  });

  it('off: no option receipt, and false decides exactly as absent', () => {
    for (const n of nodes)
      for (const seed of [1, 42]) {
        const plan = n.plan;
        const a = barrelPlanRollDecide(n, BASE, seed, plan);
        const b = barrelPlanRollDecide(
          n,
          { ...BASE, omahaBarrelPlanRollIsPriced: false },
          seed,
          plan
        );
        expect(decisionKey(b.decision)).toBe(decisionKey(a.decision));
        expect([...a.fired, ...b.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))).toBe(
          false
        );
      }
  });

  for (const second of LOOKS)
    it(`off (${second ? 'second' : 'fast'} look), the drawn plan decides on these turn nodes (the sites are real rolls)`, () => {
      let differ = 0;
      for (const n of r6Turn)
        for (const seed of SEEDS)
          if (
            decisionKey(barrelPlanRollDecide(n, BASE, seed, true, second).decision) !==
            decisionKey(barrelPlanRollDecide(n, BASE, seed, false, second).decision)
          )
            differ++;
      expect(differ).toBeGreaterThan(0);
    });

  for (const second of LOOKS)
    it(`on (${second ? 'second' : 'fast'} look), heads-up turn: the drawn plan no longer decides; it yields to V38`, () => {
      let yielded = 0;
      for (const n of r6Turn)
        for (const seed of SEEDS) {
          const t = barrelPlanRollDecide(n, B, seed, true, second);
          const f = barrelPlanRollDecide(n, B, seed, false, second);
          expect(decisionKey(t.decision)).toBe(decisionKey(f.decision));
          if (t.fired.has('omaha_bluff_roll_priced_barrel_plan')) yielded++;
        }
      expect(yielded).toBeGreaterThan(0);
    });

  it('on: the river barrel plan is the river option, untouched', () => {
    for (const n of r6River)
      for (const plan of [true, false])
        expect(decisionKey(barrelPlanRollDecide(n, B, 7, plan).decision)).toBe(
          decisionKey(barrelPlanRollDecide(n, BASE, 7, plan).decision)
        );
  });

  for (const second of LOOKS)
    it(`on (${second ? 'second' : 'fast'} look): no V86 persona probe or combo-draw pump bet anywhere heads-up`, () => {
      for (const n of nodes.filter((x) => !x.tag.startsWith('r8_') && x.tag !== 'ctrl_facing'))
        for (const seed of SEEDS) {
          const on = barrelPlanRollDecide(n, B, seed, n.plan, second);
          if (isWager(on.decision))
            expect([...on.fired].some((k) => PROBE_BETS.test(k))).toBe(false);
        }
    });

  it('on: the V86 persona probe and combo-draw pump sites yield where they are reached', () => {
    const fired = new Set<string>();
    for (const n of nodes.filter((x) => x.tag === 'r4' || x.tag === 'r5'))
      for (const seed of SEEDS)
        for (const k of barrelPlanRollDecide(n, B, seed, n.plan).fired)
          if (k.startsWith('omaha_bluff_roll_priced_')) fired.add(k);
    expect(
      fired.has('omaha_bluff_roll_priced_v86_probe') ||
        fired.has('omaha_bluff_roll_priced_combo_draw_pump')
    ).toBe(true);
  });

  it('facing a wager (the flop semi-bluff raise rolls): the decision is unchanged', () => {
    for (const n of r8)
      for (const seed of SEEDS)
        expect(decisionKey(barrelPlanRollDecide(n, B, seed).decision)).toBe(
          decisionKey(barrelPlanRollDecide(n, BASE, seed).decision)
        );
  });

  it('game scope 5 (horse.omahaGameScope.omahaBarrelPlanRollIsPriced = 5): PLO4 untouched, PLO5 acts', () => {
    const S5 = { ...B, omahaOptionGameScope: { omahaBarrelPlanRollIsPriced: 5 } };
    let plo4 = 0;
    let plo5 = 0;
    for (const n of r6Turn)
      for (const seed of SEEDS)
        for (const plan of [true, false]) {
          const on = barrelPlanRollDecide(n, S5, seed, plan);
          if (n.gv === 'plo4') {
            plo4++;
            expect(decisionKey(on.decision)).toBe(
              decisionKey(barrelPlanRollDecide(n, BASE, seed, plan).decision)
            );
            expect([...on.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))).toBe(false);
            expect(
              on.fired.has('omaha_option_game_scope_omahaBarrelPlanRollIsPriced_off_in_plo4_seen')
            ).toBe(true);
          } else {
            plo5++;
            expect(decisionKey(on.decision)).toBe(
              decisionKey(barrelPlanRollDecide(n, B, seed, plan).decision)
            );
          }
        }
    expect(plo4).toBeGreaterThan(0);
    expect(plo5).toBeGreaterThan(0);
  });

  it('outside PLO4/PLO5 cash (a tournament) it is inert', () => {
    for (const n of nodes.slice(0, 50)) {
      const t = { ...n, gs: { ...structuredClone(n.gs), gameMode: 'tournament' } as typeof n.gs };
      const on = barrelPlanRollDecide(t, B, 7, n.plan);
      expect([...on.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))).toBe(false);
    }
  });
});
