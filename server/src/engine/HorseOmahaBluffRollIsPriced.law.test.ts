/**
 * LAW: IN A QUALIFIED SPOT A HORSE BLUFF IS NEVER RANDOM (PLO-OWNER lead-11 lane bluff 2026-11-29; owner order Nov 29
 * "IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM"; omahaRiverBluffRollIsPriced and omahaFlopTurnBluffRollIsPriced,
 * each default OFF). On real PLO4/PLO5 cash decisions with nothing to call (the deciding Horse's own cards only):
 * - off (absent or false) neither option fires a receipt and the decision is the same;
 * - the river option: no river bet is drawn by the river frequency table, its leads, the multiway table, the V17
 *   probe or the generic ladder; a river wager the off engine does not make is made only by a priced river rule;
 * - the flop/turn option, heads-up: no bet from the flop/turn frequency table or a V86 persona probe; multiway the
 *   decision is unchanged; it never touches the river, the river option never touches the flop or the turn;
 * - outside PLO4/PLO5 cash (a tournament) both are inert.
 */
import { describe, expect, it } from 'vitest';
import {
  bluffRollDecide,
  isWager,
  loadBluffRollNodes,
} from './HorseOmahaBluffRollIsPriced.test-support.js';
import { omahaBluffRollSiteIsOn, OMAHA_BLUFF_ROLL_SITES } from './HorseOmahaBluffRollIsPriced.js';

const BASE = {
  omahaRiverBluffIsPricedOnBlockers: true,
  omahaRiverBluffIsPricedOnRangeAdvantage: true,
  omahaMultiwayRiverBluffIsPricedOnBlockers: true,
  omahaCardImpact: true,
};
// PAIR (lead-12 2026-12-01): the river roll option acts only with its math leg C on
const R = {
  ...BASE,
  omahaRiverBluffRollIsPriced: true,
  omahaRiverBluffIsPricedOnPeopleFolds: true,
};
const R_ALONE = { ...BASE, omahaRiverBluffRollIsPriced: true };
const F = { ...BASE, omahaFlopTurnBluffRollIsPriced: true };
const SEEDS = [1, 7, 42];
const ROLL_BETS =
  /^(river_bluff_baseline_(junk|missedDraw|blocker|blockerAndDraw)|river_lead_bluff_|river_bluff_multiway_selected_|v17_river_probe)/;
const FT_ROLL_BETS =
  /^(ft_bluff_baseline_(cbet|barrel|delayed|probe|stab)_|v86_range_cbet_or_probe|v86_lag_bully_counter|v86_plo_combo_draw_pump)/;
const PRICED_RIVER = new Set([
  'omaha_river_bluff_priced',
  'omaha_river_bluff_priced_on_range',
  'omaha_multiway_river_bluff_priced_on_blockers',
  'omaha_river_value_bet_priced',
  'omaha_card_impact_press_bet',
  'omaha_card_impact_freeroll_pot',
  // the math leg C, on with R since the pair rule (lead-12 2026-12-01)
  'omaha_river_bluff_priced_on_people_folds',
]);
const key = (d: { action: string; amount?: number }) =>
  `${d.action}:${typeof d.amount === 'number' ? d.amount.toFixed(2) : '-'}`;
const opponents = (n: ReturnType<typeof loadBluffRollNodes>[number]) =>
  (n.gs.players ?? []).filter((p) => p.seat !== n.player.seat && !p.is_folded && !p.is_sitting_out)
    .length;

describe('LAW: an unpriced Horse bluff roll yields to the price (PLO4/PLO5 cash, nothing to call)', () => {
  const nodes = loadBluffRollNodes();
  const river = nodes.filter((n) => n.street === 'river');
  const flopTurn = nodes.filter((n) => n.street !== 'river');

  it('the fixture holds real roll sites on every street and both games', () => {
    expect(nodes.filter((n) => n.tag === 'river_roll').length).toBeGreaterThanOrEqual(20);
    expect(nodes.filter((n) => n.tag === 'ft_roll').length).toBeGreaterThanOrEqual(20);
    expect(new Set(nodes.map((n) => n.gv))).toEqual(new Set(['plo4', 'plo5']));
  });

  it('the site table: river sites are the river option, the rest the flop/turn option', () => {
    for (const s of OMAHA_BLUFF_ROLL_SITES) {
      const riverSite = s === 'river_table' || s === 'multiway_river_table' || s === 'river_ladder';
      expect(
        omahaBluffRollSiteIsOn(
          { omahaRiverBluffRollIsPriced: true, omahaRiverBluffIsPricedOnPeopleFolds: true },
          s,
          'river'
        )
      ).toBe(riverSite || s === 'barrel_plan');
      // PAIR (lead-12 2026-12-01): without C the river option owns no site
      expect(omahaBluffRollSiteIsOn({ omahaRiverBluffRollIsPriced: true }, s, 'river')).toBe(false);
      expect(omahaBluffRollSiteIsOn({ omahaFlopTurnBluffRollIsPriced: true }, s, 'turn')).toBe(
        !riverSite
      );
      expect(omahaBluffRollSiteIsOn({}, s, 'turn')).toBe(false);
    }
  });

  it('off: no option receipt, and false decides exactly as absent', () => {
    for (const n of nodes)
      for (const seed of SEEDS) {
        const a = bluffRollDecide(n, BASE, seed);
        const b = bluffRollDecide(
          n,
          { ...BASE, omahaRiverBluffRollIsPriced: false, omahaFlopTurnBluffRollIsPriced: false },
          seed
        );
        expect(key(b.decision)).toBe(key(a.decision));
        expect([...a.fired, ...b.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))).toBe(
          false
        );
      }
  });

  it('PAIR (lead-12 2026-12-01): the river roll option without its math leg decides exactly as off', () => {
    for (const n of river)
      for (const seed of SEEDS) {
        const off = bluffRollDecide(n, BASE, seed);
        const alone = bluffRollDecide(n, R_ALONE, seed);
        expect(key(alone.decision)).toBe(key(off.decision));
        expect([...alone.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))).toBe(false);
      }
  });

  it("river option: no river bet is rolled; a river wager the off engine does not make is a priced rule's", () => {
    let yielded = 0;
    for (const n of river)
      for (const seed of SEEDS) {
        const off = bluffRollDecide(n, BASE, seed);
        const on = bluffRollDecide(n, R, seed);
        if ([...on.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))) yielded++;
        if (isWager(on.decision)) expect([...on.fired].some((k) => ROLL_BETS.test(k))).toBe(false);
        if (isWager(on.decision) && !isWager(off.decision))
          expect([...on.fired].some((k) => PRICED_RIVER.has(k))).toBe(true);
        expect(on.decision.action === 'raise').toBe(false);
      }
    expect(yielded).toBeGreaterThan(0);
  });

  it('flop/turn option: heads-up no table or persona-probe bet; multiway unchanged', () => {
    let yielded = 0;
    for (const n of flopTurn)
      for (const seed of SEEDS) {
        const on = bluffRollDecide(n, F, seed);
        if (opponents(n) === 1) {
          if ([...on.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))) yielded++;
          if (isWager(on.decision))
            expect([...on.fired].some((k) => FT_ROLL_BETS.test(k))).toBe(false);
        } else {
          expect(key(on.decision)).toBe(key(bluffRollDecide(n, BASE, seed).decision));
          expect([...on.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))).toBe(false);
        }
      }
    expect(yielded).toBeGreaterThan(0);
  });

  it("each option leaves the other's streets alone", () => {
    for (const n of flopTurn)
      expect(key(bluffRollDecide(n, R, 7).decision)).toBe(
        key(bluffRollDecide(n, BASE, 7).decision)
      );
    for (const n of river)
      expect(key(bluffRollDecide(n, F, 7).decision)).toBe(
        key(bluffRollDecide(n, BASE, 7).decision)
      );
  });

  it('the river math leg (omahaRiverBluffIsPricedOnPeopleFolds) only turns a heads-up river check into a priced bluff', () => {
    const C = { ...BASE, omahaRiverBluffIsPricedOnPeopleFolds: true };
    let acted = 0;
    for (const n of river)
      for (const seed of SEEDS) {
        const off = bluffRollDecide(n, BASE, seed);
        const on = bluffRollDecide(n, C, seed);
        if (on.fired.has('omaha_river_bluff_priced_on_people_folds')) {
          acted++;
          expect(off.decision.action).not.toBe('raise');
          expect(isWager(on.decision)).toBe(true);
          expect(opponents(n)).toBe(1);
        } else expect(key(on.decision)).toBe(key(off.decision));
      }
    expect(acted).toBeGreaterThan(0);
    for (const n of flopTurn)
      expect(key(bluffRollDecide(n, C, 7).decision)).toBe(
        key(bluffRollDecide(n, BASE, 7).decision)
      );
  });

  it('outside PLO4/PLO5 cash (a tournament) both are inert', () => {
    for (const n of nodes.slice(0, 40)) {
      const t = { ...n, gs: { ...structuredClone(n.gs), gameMode: 'tournament' } as typeof n.gs };
      const on = bluffRollDecide(
        t,
        { ...BASE, omahaRiverBluffRollIsPriced: true, omahaFlopTurnBluffRollIsPriced: true },
        7
      );
      expect([...on.fired].some((k) => k.startsWith('omaha_bluff_roll_priced_'))).toBe(false);
    }
  });
});
