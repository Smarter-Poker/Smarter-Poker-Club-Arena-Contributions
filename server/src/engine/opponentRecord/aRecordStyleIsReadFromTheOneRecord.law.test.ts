/**
 * LAW (opponentRecordIsOnePerPlayer, stage 2 R5, bar SJ13): a covered opponent's postflop style (aggression by street,
 * river size buckets shown / strong) is read from his ONE record at every size, speed, game and worker; the
 * per-worker, per-size style maps are not read for him while the option is on. Off: the maps, exactly as before.
 * The record's style cell is a function of the SET of hands (order-free, SJ3b). Mutation: the HorseMind read sites
 * are scanned; restoring a map read for a covered opponent fails.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HorseMind } from '../HorseMind.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  applyRecordStyle,
  emptyRecordSections,
  recordStyleForRead,
  recordStyleOfHand,
  type OpponentRecordSections,
} from './OpponentRecordSections.js';
import { OPPONENT_RECORD_CONSTANTS } from './OpponentRecordConstants.js';
import { opponentRecordRead } from './OpponentRecordRead.js';
import { clearDecisionRecord, installDecisionRecord } from './OpponentRecordDecision.js';

const U = '50000000-0000-4000-8000-0000000000c1';
const V = '50000000-0000-4000-8000-0000000000c2';
const hand = (bettor: string, frac: number, shownStrong: boolean | null) => ({
  actions: [
    { userId: V, stage: 'preflop', action: 'call', amount: 10 },
    { userId: bettor, stage: 'preflop', action: 'call', amount: 10 },
    { userId: bettor, stage: 'flop', action: 'bet', amount: 10 },
    { userId: V, stage: 'flop', action: 'call', amount: 10 },
    { userId: bettor, stage: 'turn', action: 'bet', amount: 20 },
    { userId: V, stage: 'turn', action: 'call', amount: 20 },
    { userId: bettor, stage: 'river', action: 'bet', amount: Math.round(80 * frac) },
    { userId: V, stage: 'river', action: 'call', amount: Math.round(80 * frac) },
  ],
  showdown:
    shownStrong === null
      ? []
      : [{ userId: bettor, mucked: false, handName: shownStrong ? 'flush' : 'one pair' }],
});
function build(order: number[], ctx = { mode: 'cash', size: 'full', speed: 'table' } as const) {
  const hands = [hand(U, 1, true), hand(U, 0.4, false), hand(U, 0.6, null), hand(U, 1.5, true)];
  const s = emptyRecordSections();
  for (const i of order) {
    const h = recordStyleOfHand(hands[i]!.actions, hands[i]!.showdown);
    applyRecordStyle(s, ctx, h.agg.get(U), h.river.get(U));
  }
  return s;
}
const C = OPPONENT_RECORD_CONSTANTS;
afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  clearDecisionRecord();
});
function install(
  rows: Partial<Record<'plo4' | 'plo5' | 'nlh', OpponentRecordSections>>,
  withStyle = true
) {
  const ctx = { family: 'plo4', mode: 'cash', size: 'hu', speed: 'lightning' } as const;
  installDecisionRecord({
    v: 1,
    ctx,
    constants: C.version,
    opponents: { [U]: opponentRecordRead(rows, ctx, C) },
    sty: { [U]: withStyle ? recordStyleForRead(rows, ctx, C) : { a: null, z: null } },
  });
}
/** 300 hands of preflop/postflop counts in his full-table context (so the style read has counters to stand on). */
function withCounts(s: OpponentRecordSections): OpponentRecordSections {
  for (let i = 0; i < 300; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    for (const f of ['hands', 'vpip', 'rfiOpp', 'betCheckedToOpp', 'foldToBetOpp'] as const)
      inc[RECORD_FIELDS.indexOf(f as never)] = 1;
    if (i % 3) inc[RECORD_FIELDS.indexOf('betCheckedTo' as never)] = 1;
    applyRecordHand(
      s,
      { mode: 'cash', size: 'full', speed: 'table' },
      1e9 + i,
      (1e9 + i).toString(16),
      inc
    );
  }
  return s;
}
function styleOf(on: boolean): string {
  HorseMind.setDecisionScope('omaha:hu' as never, 'plo4', 'cash');
  HorseMind.setDecisionReadOptions(on ? { opponentRecordIsOnePerPlayer: true } : {});
  const r = HorseMind.styleReadUncounted(U);
  HorseMind.setDecisionScope(null);
  return JSON.stringify(r.signals);
}

describe("LAW: a covered opponent's style is read from his one record (R5)", () => {
  it('the style cell is the same bytes whatever order the hands arrived in (SJ3b)', () => {
    expect(JSON.stringify(build([0, 1, 2, 3]))).toBe(JSON.stringify(build([3, 1, 0, 2])));
    const s = build([0, 1, 2, 3]).sty!['cash.full.table']!;
    expect(s.a!.flop.aggr).toBe(4);
    expect(s.z!.large).toEqual({ bets: 1, shown: 1, strong: 1 });
    expect(s.z!.overbet).toEqual({ bets: 1, shown: 1, strong: 1 });
    expect(s.z!.small).toEqual({ bets: 1, shown: 1, strong: 0 });
    expect(s.z!.medium).toEqual({ bets: 1, shown: 0, strong: 0 });
  });
  it('a context, speed and game he never played reads his record at the measured agreement, never empty', () => {
    const full = build([0, 1, 2, 3]);
    const ctx = { family: 'plo5', mode: 'cash', size: 'hu', speed: 'lightning' } as const;
    const r = recordStyleForRead({ plo4: full }, ctx, C);
    expect(r.a!.flop.aggr).toBeCloseTo(4 * C.rhoGame.betCheckedTo, 9);
    const same = recordStyleForRead({ plo4: full }, { ...ctx, family: 'plo4' }, C);
    expect(same.a!.flop.aggr).toBeCloseTo(4 * C.rhoContext.betCheckedTo, 9);
    const own = recordStyleForRead(
      { plo4: full },
      { ...ctx, family: 'plo4', size: 'full', speed: 'table' },
      C
    );
    expect(own.a!.flop.aggr).toBe(4);
    const tourn = recordStyleForRead(
      { plo4: full },
      { ...ctx, family: 'plo4', mode: 'tournament', size: 'full', speed: 'table' },
      C
    );
    // the other mode at half the agreement: the WIDE prior (SJ14 too thin)
    expect(tourn.a!.flop.aggr).toBeCloseTo(4 * C.rhoContext.betCheckedTo * 0.5, 9);
  });
  it("ON: the decision reads his record's style, never this worker's per-size map", () => {
    HorseMind.enableHarnessStyleLearning(true);
    // this worker's map says the opposite of his record: never aggressive, in this exact context
    const passive = {
      flop: { aggr: 0, passive: 40, raiseOpps: 0, raises: 0 },
      turn: { aggr: 0, passive: 40, raiseOpps: 0, raises: 0 },
      river: { aggr: 0, passive: 40, raiseOpps: 0, raises: 0 },
    };
    const many = build([0, 1, 2, 3, 0, 1, 2, 3].map((x) => x));
    for (let i = 0; i < 20; i++) {
      const h = recordStyleOfHand(hand(U, 1, true).actions, hand(U, 1, true).showdown);
      applyRecordStyle(
        many,
        { mode: 'cash', size: 'full', speed: 'table' },
        h.agg.get(U),
        h.river.get(U)
      );
    }
    withCounts(many);
    install({ plo4: many }, false);
    const onWithoutStyle = styleOf(true);
    install({ plo4: many });
    const onNoMap = styleOf(true);
    expect(onNoMap).not.toBe(onWithoutStyle); // his record's style is what the decision reads
    HorseMind.importStyleAggression([
      { user_id: U, variant: 'plo4', mode: 'cash', size: 'hu', aggression: passive },
    ]);
    HorseMind.enableHarnessStyleLearning(false);
    expect(styleOf(true)).toBe(onNoMap); // the map is not read for a covered opponent
  });
  it('source: every per-size style map read in a decision is behind the record read (mutation: a bare map read fails)', () => {
    const src = readFileSync(fileURLToPath(new URL('../HorseMind.ts', import.meta.url)), 'utf8');
    const reads = [...src.matchAll(/(sizeShownMap|aggressionMap)\.get\(/g)].map((m) => {
      const before = src.slice(Math.max(0, m.index! - 260), m.index!);
      return /recStyle\b[\s\S]*$/.test(before);
    });
    expect(reads.length).toBe(3);
    expect(reads.every(Boolean)).toBe(true);
    const mutated = src.replace(
      /const agg = recStyle\s*\?\s*\(recStyle\.a \?\? undefined\)\s*:\s*variant\s*\?/,
      'const agg = variant ?'
    );
    expect(mutated).not.toBe(src);
    const mreads = [...mutated.matchAll(/(sizeShownMap|aggressionMap)\.get\(/g)].map((m) =>
      /recStyle\b[\s\S]{0,40}$/.test(mutated.slice(Math.max(0, m.index! - 260), m.index!))
    );
    expect(mreads.every(Boolean)).toBe(false);
  });
});
