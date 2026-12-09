/**
 * LAW: A PLO6 POSTFLOP DECISION PRICES ITS EQUITY AT THE MEASURED BUDGET (PLO lead-16 worker plo6-bluff, 2026-12-08,
 * plo6EquityBudgetIsMeasured, default OFF; docs/horse-root-causes.d/plo6-equity-budget-was-never-measured.md).
 *
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully. PLO6 drew the smallest Monte
 * Carlo budget of any game (120 samples) and its estimates carry an SD of about 0.04 at real nodes. With the option a
 * PLO6 high cash postflop decision draws every estimate at depth 2.5 (the real PLO6 node of hand 58466632): the
 * decision's Monte Carlo work is 2.5x the option-off work at the same node and stream, and the acted decision names
 * the option per hand. PLO5, preflop and tournaments are identical on and off. On costs less than 3x off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import { equityWorkCounters } from './HorseEval.js';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { PLO6_EQUITY_BUDGET_DEPTH, plo6EquityBudgetDepth } from './HorsePlo6EquityBudget.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import FIXTURE from './fixtures/horse-plo6-token-priced-call-58466632.json';
import type { Card, CardRank, CardSuit } from '../types.js';

const ORD = 17;
const SEAT = 3;
const ON = { plo6EquityBudgetIsMeasured: true };
const SUITS: Record<string, CardSuit> = { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' };
const cards = (t: string): Card[] =>
  t.split(' ').map((c) => ({ rank: c[0] as CardRank, suit: SUITS[c[1]] }));

function spot(variant: string, hole: string, edit?: (fx: any, node: any) => void) {
  const fx = structuredClone(FIXTURE) as any;
  fx.variant = variant;
  fx.hole = { [String(SEAT)]: cards(hole) };
  for (const a of fx.actions) {
    if (!a.publicNode) continue;
    a.publicNode.variant = variant;
    if (a.ord === ORD && edit) edit(fx, a.publicNode);
  }
  const f = fx as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === ORD)!);
}
const PLO6_HOLE = '6d Qs 4d 9c Jd 2c';
const SEEDS = Array.from({ length: 10 }, (_, i) => i + 1);

/** Monte Carlo samples one profile's decisions draw over the seeds. */
function samples(st: ReturnType<typeof spot>, opts: Record<string, unknown>): number {
  const p = replayProfiles(st.pn.mode)[0];
  const before = equityWorkCounters().samples;
  replayAt(st, p, SEEDS, opts);
  return equityWorkCounters().samples - before;
}

describe('LAW: a PLO6 postflop decision prices its equity at the measured budget (plo6EquityBudgetIsMeasured)', () => {
  afterEach(() => HorseMind.reset());

  it('the measured depth is 2.5 and applies only with the option on', () => {
    expect(PLO6_EQUITY_BUDGET_DEPTH).toBe(2.5);
    const st = spot('plo6', PLO6_HOLE);
    expect(plo6EquityBudgetDepth(true, st.gs)).toBe(2.5);
    expect(plo6EquityBudgetDepth(false, st.gs)).toBe(1);
  });

  it('a real PLO6 node: the decision draws 2.5x the Monte Carlo samples and names the option every time', () => {
    const st = spot('plo6', PLO6_HOLE);
    const off = samples(st, {});
    const on = samples(st, ON);
    expect(off).toBeGreaterThan(0);
    // floor() of 2.5x per estimate: at least 2.3x the option-off work, never more than 2.5x
    expect(on / off).toBeGreaterThanOrEqual(2.3);
    expect(on / off).toBeLessThanOrEqual(2.5 + 1e-9);
    for (const r of replayProfiles('cash').map((p) => replayAt(st, p, SEEDS, ON)))
      expect(r.receipts.plo6_equity_budget_measured, r.profile).toBe(SEEDS.length);
  }, 300_000);

  it.each([
    ['PLO5 is never touched', () => spot('plo5', '6d Qs 4d 9c Jd')],
    [
      'a tournament',
      () =>
        spot('plo6', PLO6_HOLE, (f, n) => {
          f.fmt = 'tour';
          for (const a of f.actions) if (a.publicNode) a.publicNode.mode = 'tournament';
          n.mode = 'tournament';
        }),
    ],
  ] as const)(
    'out of scope (%s): identical on and off, the same Monte Carlo work, no receipt',
    (_name, make) => {
      const st = make();
      const p = replayProfiles(st.pn.mode);
      const on = p.map((x) => replayAt(st, x, SEEDS, ON));
      const off = p.map((x) => replayAt(st, x, SEEDS, {}));
      expect(on.map((r) => r.decisions)).toEqual(off.map((r) => r.decisions));
      for (const r of on) expect(r.receipts.plo6_equity_budget_measured ?? 0).toBe(0);
      expect(samples(st, ON)).toBe(samples(st, {}));
    },
    300_000
  );

  it('preflop PLO6 is out of scope', () => {
    const st = spot('plo6', PLO6_HOLE);
    expect(plo6EquityBudgetDepth(true, { ...st.gs, stage: 'preflop' } as never)).toBe(1);
  });

  it('on costs less than 3x off at the in-scope node (measureRelativeCost)', () => {
    const st = spot('plo6', PLO6_HOLE);
    const p = replayProfiles('cash')[0];
    const cost = measureRelativeCost(
      () => replayAt(st, p, [1, 2], ON),
      () => replayAt(st, p, [1, 2], {})
    );
    console.info(`[plo6 equity budget] ratio ${cost.ratio.toFixed(2)} (limit 3)`);
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});
