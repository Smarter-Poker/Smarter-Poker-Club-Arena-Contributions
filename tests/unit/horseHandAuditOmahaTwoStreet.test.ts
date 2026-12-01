/**
 * The PLO hand audit's TWO-STREET price and the committed placer (2026-12-01, PLO-OWNER lead-12 worker SCORER2).
 *
 * The audit priced one street: the check and call branches got no later-street value while a bet collected its fold
 * equity now, and a Horse raise was priced with a fold share that counted Horses folding to people's raises. Four build
 * cycles of Horse options were judged on those numbers (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, P13). These tests
 * pin: the one-street result is unchanged by the two-street block (every old column and verdict stays readable as
 * before); the raise fold cell of the two-street price counts only responders to a HORSE raise; the audit csv keeps
 * its old columns in order and adds the two-street and realised columns after them; the placer places exactly as the
 * lane placer did and carries prices that price the recorded action as the audit row does.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHand } from '../../scripts/ops/horse-hand-audit-omaha-lib/hand.mjs';
import { measurePopulation, contRate } from '../../scripts/ops/horse-hand-audit-omaha-lib/pop.mjs';
import { gradeDecision } from '../../scripts/ops/horse-hand-audit-omaha-lib/grade.mjs';
import { DECISION_COLS, csv } from '../../scripts/ops/horse-hand-audit-omaha-lib/report.mjs';
import { buildAudit } from '../../scripts/ops/horse-hand-audit-omaha.mjs';
import { parseCsv, placeNodes } from '../../scripts/ops/horse-hand-audit-omaha-place-nodes.mjs';
import { placedDecisions, placedPriceOf } from '../../server/src/benchmark/AuditedDecisionReplay';

const FIXTURE = resolve(__dirname, '../fixtures/horse-hand-audit-omaha/hands.json');
const rows = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const tables = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../scripts/ops/horse-hand-audit-omaha-lib/range-tables.json'),
    'utf8'
  )
);
const FAST = { M: 400, N: 600, seed: 7 };

describe('the two-street price leaves the one-street audit untouched', () => {
  const hands = rows.map(parseHand);
  const pop = measurePopulation(hands);
  const graded: { street: string; g: Record<string, unknown>; g0: Record<string, unknown> }[] = [];
  for (const h of hands)
    for (let di = 0; di < h.decisions.length; di++) {
      const d = h.decisions[di];
      if (!h.byUid.get(d.u)?.isHorse || !h.shown.has(d.u)) continue;
      const g = gradeDecision(h, di, tables, pop, FAST);
      const g0 = gradeDecision(h, di, tables, pop, { ...FAST, twoStreet: false });
      if (g && g0) graded.push({ street: d.street, g, g0 });
    }
  it('every one-street field is identical with and without the two-street block', () => {
    expect(graded.length).toBeGreaterThan(5);
    for (const { g, g0 } of graded) {
      const { two, ...one } = g;
      const { two: none, ...one0 } = g0;
      expect(none).toBeNull();
      expect(two).toBeTruthy();
      expect(one).toEqual(one0);
    }
  });
  it('on the river and preflop the two-street price is the one-street price except a raise', () => {
    for (const { street, g } of graded) {
      if (street !== 'river' && street !== 'preflop') continue;
      const two = g.two as { options: { a: string; ev: number }[] };
      const one = g.options as { a: string; ev: number }[];
      for (const o of two.options) {
        if (o.a.startsWith('raise') && street === 'river') continue;
        const m = one.find((x) => x.a === o.a);
        if (m) expect(o.ev).toBeCloseTo(m.ev, 9);
      }
    }
  });
});

describe('the two-street raise fold share counts only responders to a HORSE raise', () => {
  const base = rows[0];
  const pre = base.ac.slice(0, 4);
  const hand = (id: string, flop: unknown[]) => ({ ...base, id, ac: [...pre, ...flop] });
  // A: the person bets the flop, the Horse raises, the person folds. B: the Horse bets, the person raises, the Horse folds.
  const A = hand('00000000-0000-4000-8000-0000000000a1', [
    [2, 'flop', 'bet', 1, 'human', null, 2, 0, 'p1'],
    [1, 'flop', 'raise', 4, 'horse_policy', null, 3, 1, 'h1'],
    [2, 'flop', 'fold', 0, 'human', null, 7, 3, 'p1'],
  ]);
  const B = hand('00000000-0000-4000-8000-0000000000b1', [
    [2, 'flop', 'check', 0, 'human', null, 2, 0, 'p1'],
    [1, 'flop', 'bet', 1, 'horse_policy', null, 2, 0, 'h1'],
    [2, 'flop', 'raise', 4, 'human', null, 3, 1, 'p1'],
    [1, 'flop', 'fold', 0, 'horse_policy', null, 7, 3, 'h1'],
  ]);
  const pop = measurePopulation([A, B].map(parseHand));
  it('a person folding to a Horse raise is counted; a Horse folding to a person raise is not', () => {
    expect(pop.get('c2|fr|p|plo4|flop|hu|pf|sr')).toEqual({ n: 1, k: 1 });
    expect([...pop.keys()].filter((k) => k.startsWith('c2|fr|h'))).toEqual([]);
    // the one-street cell counts the Horse's fold to the person's raise too (the mixing the two-street cell removes)
    expect(pop.get('rfold|plo4|flop|hu|h')).toEqual({ n: 1, k: 1 });
    // the person raised the Horse's bet: the raise-versus-a-Horse-bet cell has it
    expect(pop.get('c2|rvb|p|plo4|flop|hu|pf|sr')).toEqual({ n: 1, k: 1 });
  });
  it('a thin cell shrinks to its line, then to every line, then to the default it is given', () => {
    const r = contRate(pop, 'fr', 'p', 'plo4', 'flop', 'hu', 'pf', 'sr', 0.3);
    expect(r).toBeGreaterThan(0.3);
    expect(r).toBeLessThan(1);
    expect(contRate(pop, 'fr', 'p', 'plo5', 'turn', 'mw', 'b', 'rr', 0.42)).toBeCloseTo(0.42, 12);
  });
});

describe('the audit csv keeps its columns and adds the two-street and realised columns after them', () => {
  it('the old columns come first, in their order', () => {
    const i = DECISION_COLS.indexOf('size_band');
    expect(DECISION_COLS.slice(i + 1)).toEqual([
      'verdict2',
      'cost2_bb',
      'raw_gap2_bb',
      'best2',
      'ev_taken2_bb',
      'ev_best2_bb',
      'mtype2',
      'mclass2',
      'options2',
      'realised_bb',
    ]);
  });
  it('a graded row carries its two-street verdict and what it realised', () => {
    const out = buildAudit(rows, { tables, opts: FAST });
    const a = out.decisions.filter((d: { tier: string }) => d.tier === 'A');
    expect(a.length).toBeGreaterThan(0);
    for (const d of a) {
      expect(['CORRECT', 'MISTAKE']).toContain(d.verdict2);
      expect(Number.isFinite(d.realised_bb)).toBe(true);
    }
  });
});

describe('the committed placer (port of plo-postflop build-job.py) carries the audit prices', () => {
  const out = buildAudit(rows, { tables, opts: FAST });
  const decisionsCsv = parseCsv(csv(out.decisions, DECISION_COLS));
  // the by-id extract the placer reads: actions with origin, seat, stage, amount, order; the Horse's own cards
  const extractHands = rows.map(
    (r: { id: string; ac: unknown[][]; hc: Record<string, unknown> }) => ({
      handId: r.id,
      actions: r.ac.map((a, i) => ({
        seat: a[0],
        stage: a[1],
        action: a[2],
        amount: a[3],
        origin: a[4],
        ord: i + 1,
        publicNode: { toCall: a[7] },
      })),
      horseHoleCards: { h1: r.hc.h1 },
    })
  );
  const res = placeNodes({
    decisionsCsv,
    rawRows: rows,
    extractHands,
    setName: 'fixture',
    tables,
    opts: FAST,
  });
  it('places every tier-A postflop Horse row and prices each one', () => {
    const want = decisionsCsv.filter(
      (r: { tier: string; street: string }) => r.tier === 'A' && r.street !== 'preflop'
    ).length;
    expect(want).toBeGreaterThan(0);
    expect(res.nodes.length).toBe(want);
    expect(res.priceStats).toEqual({ priced: want, notLocated: 0, unpriced: 0, priceDrift: 0 });
  });
  it('the prices read the recorded action at the audit row own one-street EV, and the scorer accepts them', () => {
    const hands = new Map(rows.map((r: { id: string }) => [r.id, parseHand(r)]));
    for (const n of res.nodes) {
      const h = hands.get(n.hand) as ReturnType<typeof parseHand>;
      const uid = h.players.find((p: { seat: number }) => p.seat === n.seat).uid;
      const d = h.decisions.filter(
        (e: { u: string; street: string; origin: string }) =>
          e.u === uid && e.street === n.street && e.origin !== 'forced'
      )[n.k];
      const a = n.recorded.action;
      const amount = a === 'bet' ? (d.amt - d.myCom) / h.bb : a === 'raise' ? d.amt / h.bb : null;
      const v = placedPriceOf(n.prices, 'oneStreet', a, amount);
      expect(v).not.toBeNull();
      expect(v as number).toBeCloseTo(Number(n.meta.ev_taken_bb), 3);
    }
    const lines = res.nodes
      .map(({ meta: _m, ...x }: { meta: unknown }) => JSON.stringify(x))
      .join('\n');
    const parsed = placedDecisions(lines);
    expect(parsed.unplaced).toEqual([]);
    expect(parsed.decisions.every((x) => x.prices !== undefined)).toBe(true);
  });
});
