/**
 * LAW: V38'S HEADS-UP FLOP/TURN FOLD MODEL READS PEOPLE (PLO-OWNER lead-11 lane bluff job B 2026-11-29,
 * omahaFlopTurnBluffIsLinePriced, default OFF). The fold share is m x s / (P + s): his own record over the person
 * population -> people's heads-up cell (line, pot type, size) -> equilibrium. On real PLO4/PLO5 decisions with
 * nothing to call (the deciding Horse's own cards only): off decides exactly as absent and fires nothing; on, it acts
 * only heads-up on the flop or the turn (multiway, the river and a tournament are unchanged); a thin or unmeasured
 * cell is the equilibrium; a record moves the people multiplier by the ratio of his shrunk read to the population.
 * THE LINE (job C, corrected lead-12 lane line2 2026-12-01): a called flop or turn bet and a check each carry their
 * own later-street value on the same footing; each is never below 0, grows with the pot, is 0 with no stack behind,
 * is near 0 against a person whose own records never fold; the check's is scaled by people's measured chance to check
 * it through; the river leg is credited only on the live river logic's measured share of river bluffs.
 * L3/L4: a line-priced spot decides deterministically (the same action and size on every seed); people's raise share
 * of each cell is a measured share; the two lines' errors are kept per cell, so the lines' shared cells cancel in the
 * difference and a line compared with itself carries no error.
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
  omahaLineBetContinuation,
  omahaLineCheckContinuation,
  omahaLineRiverValue,
  omahaV38PeopleLeadShare,
  omahaV38PeopleRaiseShare,
  omahaLineBetContinuationSe,
  omahaLineCheckContinuationSe,
  omahaLineErrAdd,
  omahaLineErrNorm,
  OMAHA_LINE_RIVER_REALIZATION,
  type OmahaLineContext,
  type OmahaLineRecords,
} from './HorseOmahaV38PeopleFold.js';
import { evaluateSpot } from './HorseEvEngine.js';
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

  it('the line: the later value of each line is >= 0, grows with the pot, 0 with no stack, near 0 against a station', () => {
    const none: OmahaLineRecords = { turn: null, river: null, counters: null };
    const never = { folds: 0, opps: 400 };
    const station: OmahaLineRecords = {
      turn: { small: never, big: never },
      river: { small: never, big: never },
      counters: { hit: 0, opp: 400 },
    };
    for (const g of ['plo4', 'plo5'])
      for (const ip of [false, true])
        for (const st of ['flop', 'turn'] as const) {
          const ctx = (rec: OmahaLineRecords): OmahaLineContext => ({
            variant: g,
            pot: 'S',
            rec,
            ip,
            riverPriced: false,
          });
          for (const f of [
            (P: number, S: number, r: OmahaLineRecords) =>
              omahaLineBetContinuation(ctx(r), st, P, S),
            (P: number, S: number, r: OmahaLineRecords) =>
              omahaLineCheckContinuation(ctx(r), st, 'agg', P, S),
          ]) {
            const small = f(10, 200, none);
            const big = f(40, 200, none);
            expect(small).toBeGreaterThan(0);
            expect(big).toBeGreaterThan(small);
            expect(f(40, 0, none)).toBe(0);
            const vs = f(40, 200, station);
            expect(vs).toBeGreaterThanOrEqual(0);
            expect(vs).toBeLessThan(big / 4);
            for (const bad of [Number.NaN, -1, 0]) expect(f(bad, 200, none)).toBe(0);
          }
        }
  });

  it('the line: people check-through chances are measured shares; the river leg is the live river share', () => {
    for (const g of ['plo4', 'plo5'] as const) {
      for (const st of ['flop', 'turn', 'river'] as const)
        for (const role of ['first', 'checkedTo'] as const)
          for (const line of ['agg', 'vsAgg', 'chk'] as const)
            for (const pot of ['L', 'S', 'R'] as const) {
              const q = omahaV38PeopleLeadShare(g, st, role, line, pot);
              expect(q).toBeGreaterThan(0);
              expect(q).toBeLessThan(1);
            }
      expect(omahaV38PeopleLeadShare('nlh', 'flop', 'first', 'chk', 'S')).toBe(0);
      const rec: OmahaLineRecords = { turn: null, river: null, counters: null };
      const base = { variant: g, pot: 'S' as const, rec, ip: false };
      const live = omahaLineRiverValue({ ...base, riverPriced: false }, 40, 200, 'agg');
      const rc = omahaLineRiverValue({ ...base, riverPriced: true }, 40, 200, 'agg');
      const R = OMAHA_LINE_RIVER_REALIZATION;
      expect(live / rc).toBeCloseTo(R.live[g].agg / R.rc[g].agg, 6);
      expect(R.live[g].agg).toBeLessThan(1);
    }
  });
  it('L4: people raise shares are measured shares in (0, 1); none outside PLO4/PLO5', () => {
    for (const g of ['plo4', 'plo5'])
      for (const st of ['flop', 'turn'] as const)
        for (const line of ['agg', 'vsAgg', 'chk'] as const)
          for (const pot of ['L', 'S', 'R'] as const)
            for (const ratio of [0.3, 0.6, 1]) {
              const r = omahaV38PeopleRaiseShare(g, st, line, pot, ratio);
              expect(r).not.toBeNull();
              expect(r!.rho).toBeGreaterThan(0);
              expect(r!.rho).toBeLessThan(1);
              expect(r!.se).toBeGreaterThan(0);
            }
    expect(omahaV38PeopleRaiseShare('nlh', 'flop', 'agg', 'S', 0.5)).toBeNull();
  });

  it('L4: errors are kept per cell: a line minus itself has no error, the norm is >= 0', () => {
    const rec: OmahaLineRecords = { turn: null, river: null, counters: null };
    for (const g of ['plo4', 'plo5'])
      for (const ip of [false, true]) {
        const ctx: OmahaLineContext = { variant: g, pot: 'S', rec, ip, riverPriced: false };
        const b = omahaLineBetContinuationSe(ctx, 'flop', 40, 200);
        const c = omahaLineCheckContinuationSe(ctx, 'flop', 'agg', 20, 200);
        expect(omahaLineErrNorm(b.e)).toBeGreaterThan(0);
        expect(omahaLineErrNorm(c.e)).toBeGreaterThan(0);
        const d = omahaLineErrAdd(omahaLineErrAdd({}, b.e, 1), b.e, -1);
        expect(omahaLineErrNorm(d)).toBeCloseTo(0, 12);
      }
  });

  it('L3/L4: a line-gated V38 decision never draws: no roll, the bet only on an edge beyond its error', () => {
    const base = {
      equity: 0.3,
      pot: 10,
      toCall: 0,
      stack: 200,
      effectiveStack: 200,
      street: 'flop' as const,
      inPosition: false,
      opponents: 1,
      realization: 0.9,
      minBet: 0.1,
      maxBet: 10,
      sizes: [0.33, 0.5, 0.75, 1],
      rand: () => {
        throw new Error('the gated decision drew a random number');
      },
    };
    for (const fold of [0.1, 0.3, 0.5, 0.7])
      for (const err of [0, 0.01, 0.2, 5]) {
        const spot = {
          ...base,
          foldShareOf: () => fold,
          lineGate: {
            foldErr: () => ({ cell: err }),
            betContErr: () => ({}),
            checkContErr: () => ({}),
          },
        };
        const v = evaluateSpot(spot);
        const chk = v.candidates.find((a) => a.kind === 'check')!;
        const bet = v.candidates.find((a) => a.kind === 'bet');
        if (v.pick.kind === 'bet') expect(v.pick.ev - chk.ev).toBeGreaterThan(0);
        else if (bet && err === 0) expect(bet.ev - chk.ev).toBeLessThanOrEqual(0);
        expect(evaluateSpot(spot).pick).toEqual(v.pick);
      }
  });
});
