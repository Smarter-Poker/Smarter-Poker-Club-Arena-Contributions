/**
 * LAW: V38'S HEADS-UP FLOP/TURN FOLD MODEL READS PEOPLE (PLO-OWNER lead-11 lane bluff job B 2026-11-29,
 * omahaFlopTurnBluffIsLinePriced, default OFF). The fold share is m x s / (P + s): his own record over the person
 * population -> people's heads-up cell (line, pot type, size) -> equilibrium. On real PLO4/PLO5 decisions with
 * nothing to call (the deciding Horse's own cards only): off decides exactly as absent and fires nothing; on, it acts
 * only heads-up on the flop or the turn (multiway, the river and a tournament are unchanged); a thin or unmeasured
 * cell is the equilibrium; a record moves the people multiplier by the ratio of his shrunk read to the population.
 * THE LINE (job C): a called flop or turn bet carries the value of his best later zero-equity barrel at the same
 * folds; it is never below 0, grows with the pot, is 0 with no stack behind, and is near 0 against a person whose
 * own records never fold.
 */
import { describe, expect, it } from 'vitest';
import { bluffRollDecide, loadBluffRollNodes } from './HorseOmahaBluffRollIsPriced.test-support.js';
import {
  omahaV38HisFoldMultiplier,
  omahaV38PeopleFoldMultiplier,
  omahaV38PeopleFoldShare,
  omahaV38LineOf,
  omahaV38PotTypeOf,
  omahaV38RecordMultiplier,
  omahaLineContinuationValue,
  type OmahaLineRecords,
} from './HorseOmahaV38PeopleFold.js';
import { OMAHA_FLOP_BET_PERSON_FOLD_FIT } from './HorseOmahaFlopBetMeasuredFoldShare.js';

const O = 'omahaFlopTurnBluffIsLinePriced';
const BASE = { omahaCardImpact: true };
const key = (d: { action: string; amount?: number }) =>
  `${d.action}:${typeof d.amount === 'number' ? d.amount.toFixed(2) : '-'}`;

describe('LAW: the V38 heads-up flop/turn fold model reads people (omahaFlopTurnBluffIsLinePriced)', () => {
  const nodes = loadBluffRollNodes();
  const live = (n: (typeof nodes)[number]) =>
    (n.gs.players ?? []).filter(
      (p) => p.seat !== n.player.seat && !p.is_folded && !p.is_sitting_out
    ).length;

  it('people heads-up fold near equilibrium: every measured size cell has m between 0.6 and 1.4', () => {
    for (const g of ['plo4', 'plo5'])
      for (const st of ['flop', 'turn'] as const)
        for (const r of [0.33, 0.55, 0.9]) {
          const x = omahaV38PeopleFoldMultiplier(g, st, 'agg', 'S', r);
          expect(x.n).toBeGreaterThan(100);
          expect(x.m).toBeGreaterThan(0.6);
          expect(x.m).toBeLessThan(1.4);
        }
  });

  it('outside PLO4/PLO5 the anchor; no record = people; a record moves people by his read over the population', () => {
    expect(omahaV38PeopleFoldMultiplier('plo6', 'flop', 'agg', 'S', 0.5)).toEqual({ m: 1, n: 0 });
    expect(omahaV38HisFoldMultiplier('plo4', 0.9, null)).toBe(0.9);
    const pop = OMAHA_FLOP_BET_PERSON_FOLD_FIT.personPopulation.plo4;
    const folder = omahaV38HisFoldMultiplier('plo4', 0.9, { hit: 90, opp: 100 });
    const station = omahaV38HisFoldMultiplier('plo4', 0.9, { hit: 5, opp: 100 });
    expect(folder).toBeGreaterThan(0.9);
    expect(station).toBeLessThan(0.9);
    expect(omahaV38HisFoldMultiplier('plo4', 0.9, { hit: pop * 1e6, opp: 1e6 })).toBeCloseTo(
      0.9,
      3
    );
    const f = omahaV38PeopleFoldShare('plo5', 'flop', 'agg', 'S', { counters: null }, 10, 7)!;
    expect(f).toBeGreaterThan(0);
    expect(f).toBeLessThanOrEqual(1);
  });

  it('the street record leads where it exists: a c-bet folder and a turn folder raise m, callers lower it', () => {
    const base = 0.95;
    const up = omahaV38RecordMultiplier('plo5', 'flop', 'agg', base, {
      counters: null,
      cbet: { folds: 90, opps: 100 },
    });
    const dn = omahaV38RecordMultiplier('plo5', 'flop', 'agg', base, {
      counters: null,
      cbet: { folds: 5, opps: 100 },
    });
    expect(up).toBeGreaterThan(base);
    expect(dn).toBeLessThan(base);
    const tu = omahaV38RecordMultiplier('plo4', 'turn', 'chk', base, {
      counters: null,
      turn: { small: { folds: 60, opps: 80 }, big: { folds: 40, opps: 50 } },
    });
    expect(tu).toBeGreaterThan(base);
    expect(
      omahaV38RecordMultiplier('plo4', 'turn', 'chk', base, { counters: null, turn: null })
    ).toBe(base);
  });

  it('line and pot type are read from the public history', () => {
    const h = [
      { seat: 3, stage: 'preflop', action: 'raise' },
      { seat: 4, stage: 'preflop', action: 'call' },
    ];
    expect(omahaV38LineOf(h, 'flop', 3)).toBe('agg');
    expect(omahaV38LineOf(h, 'flop', 4)).toBe('vsAgg');
    expect(omahaV38LineOf(h, 'turn', 4)).toBe('chk');
    expect(omahaV38PotTypeOf(0)).toBe('L');
    expect(omahaV38PotTypeOf(1)).toBe('S');
    expect(omahaV38PotTypeOf(3)).toBe('R');
  });

  it('off: false decides exactly as absent and fires nothing', () => {
    for (const n of nodes) {
      const a = bluffRollDecide(n, BASE, 7);
      const b = bluffRollDecide(n, { ...BASE, [O]: false }, 7);
      expect(key(b.decision)).toBe(key(a.decision));
      expect(
        a.fired.has('omaha_flop_turn_line_priced') || b.fired.has('omaha_flop_turn_line_priced')
      ).toBe(false);
    }
  });

  it('on: it prices heads-up flop/turn only; multiway, the river and a tournament are unchanged', () => {
    let priced = 0;
    for (const n of nodes) {
      const on = bluffRollDecide(n, { ...BASE, [O]: true }, 7);
      if (n.street !== 'river' && live(n) === 1) {
        if (on.fired.has('omaha_flop_turn_line_priced')) priced++;
        expect(on.decision.action).not.toBe('raise');
      } else {
        expect(on.fired.has('omaha_flop_turn_line_priced')).toBe(false);
        expect(key(on.decision)).toBe(key(bluffRollDecide(n, BASE, 7).decision));
      }
      const t = { ...n, gs: { ...structuredClone(n.gs), gameMode: 'tournament' } as typeof n.gs };
      expect(
        bluffRollDecide(t, { ...BASE, [O]: true }, 7).fired.has('omaha_flop_turn_line_priced')
      ).toBe(false);
    }
    expect(priced).toBeGreaterThan(10);
  });

  it('the line: continuation value is >= 0, grows with the pot, 0 with no stack, near 0 against a station', () => {
    const none: OmahaLineRecords = { turn: null, river: null, counters: null };
    const never = { folds: 0, opps: 400 };
    const station: OmahaLineRecords = {
      turn: { small: never, big: never },
      river: { small: never, big: never },
      counters: { hit: 0, opp: 400 },
    };
    for (const g of ['plo4', 'plo5'])
      for (const st of ['flop', 'turn'] as const) {
        const small = omahaLineContinuationValue(g, st, 'S', 10, 200, none);
        const big = omahaLineContinuationValue(g, st, 'S', 40, 200, none);
        expect(small).toBeGreaterThan(0);
        expect(big).toBeGreaterThan(small);
        expect(omahaLineContinuationValue(g, st, 'S', 40, 0, none)).toBe(0);
        const vs = omahaLineContinuationValue(g, st, 'S', 40, 200, station);
        expect(vs).toBeGreaterThanOrEqual(0);
        expect(vs).toBeLessThan(big / 4);
        for (const bad of [Number.NaN, -1, 0])
          expect(omahaLineContinuationValue(g, st, 'S', bad, 200, none)).toBe(0);
      }
  });
});
