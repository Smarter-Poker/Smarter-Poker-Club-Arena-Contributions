import { describe, expect, it } from 'vitest';
import { withDecisionFireScope, enableBrainTelemetry } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import {
  omahaOwnRecordBand,
  omahaOwnRecordBothWaysAnswer,
  ownRecordLnGamma,
} from './HorseOmahaOwnRecordBothWays.js';
import {
  decideOwnBoth,
  OWN_BOTH_BASE,
  OWN_BOTH_CALLED,
  OWN_BOTH_FOLDED,
  OWN_BOTH_ON,
  OWN_BOTH_READ,
  ownBothStates,
  recordCells,
} from './HorseOmahaOwnRecordBothWays.test-support.js';

const people = (): number => 0.35;
// the regime change of 2026-12-04: a week of bluff-heavy shown bets, then value-heavy ones
const TURNED_VALUE = recordCells(200, 0.5, 40, 1);
const TURNED_BLUFF = recordCells(200, 1, 40, 0);

describe('omahaFacingBetOwnRecordPricesBothWays: the band', () => {
  it('ln Gamma is the factorial on integers', () => {
    expect(ownRecordLnGamma(1)).toBeCloseTo(0, 9);
    expect(ownRecordLnGamma(5)).toBeCloseTo(Math.log(24), 9);
    expect(ownRecordLnGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 9);
  });
  it('GUARD (root cause: every shown bet weighed alike): bluff-heavy older bets, then 40 value bets: the change is seen and the WHOLE band is below people', () => {
    const b = omahaOwnRecordBand(TURNED_VALUE, people)!;
    expect(b.pChange).toBeGreaterThan(0.9);
    expect(b.hi).toBeLessThan(1);
    expect(b.scaleHi).toBeLessThan(0.7);
    // the count record alone still reads him above people: (8 * .35 + 100) / (8 + 240) / .35
    expect((8 * 0.35 + 100) / 248 / 0.35).toBeGreaterThan(1);
  });
  it('GUARD (two-way): value-only older bets, then 40 bluffs: the whole band is above people', () => {
    const b = omahaOwnRecordBand(TURNED_BLUFF, people)!;
    expect(b.pChange).toBeGreaterThan(0.9);
    expect(b.lo).toBeGreaterThan(1);
    expect(b.scaleLo).toBeGreaterThan(1.5);
  });
  it('a player who did not change keeps his whole record: the band holds his own long-run ratio', () => {
    const b = omahaOwnRecordBand(recordCells(200, 0.5, 40, 0.5), people)!;
    expect(b.pChange).toBeLessThan(0.5);
    expect(b.scaleLo).toBeLessThan(1);
    expect(b.scaleHi).toBeGreaterThan(1);
  });
  it('thin recent evidence widens the band (it acts less), and a few recent bets never flip a long record', () => {
    const few = omahaOwnRecordBand(recordCells(200, 0.5, 3, 1), people)!;
    const many = omahaOwnRecordBand(TURNED_VALUE, people)!;
    expect(few.hi - few.lo).toBeGreaterThan(many.hi - many.lo);
    expect(few.scaleHi).toBeGreaterThan(1);
    // no recent bet at all: the band always holds 1
    for (const v of [0, 0.3, 0.62, 1]) {
      const none = omahaOwnRecordBand(recordCells(60, v, 0, 0), people)!;
      expect(none.scaleLo).toBeLessThan(1);
      expect(none.scaleHi).toBeGreaterThan(1);
    }
  });
  it('no shown bet: no band', () => {
    expect(omahaOwnRecordBand(recordCells(0, 0, 0, 0), people)).toBeNull();
  });
  it('the answer moves only a decision the whole band contradicts, and never raises', () => {
    expect(omahaOwnRecordBothWaysAnswer(true, false, null)).toBe('fold');
    expect(omahaOwnRecordBothWaysAnswer(true, true, null)).toBeNull();
    expect(omahaOwnRecordBothWaysAnswer(false, null, true)).toBe('call');
    expect(omahaOwnRecordBothWaysAnswer(false, null, false)).toBeNull();
  });
});

describe('LAW: omahaFacingBetOwnRecordPricesBothWays acts both ways on real states, receipts only where it changes', () => {
  enableBrainTelemetry();
  const states = ownBothStates();
  const run = (on: boolean, cells: ReturnType<typeof recordCells>) =>
    states.map((s) =>
      withDecisionFireScope(() => decideOwnBoth(s, on ? OWN_BOTH_ON : OWN_BOTH_BASE, true, cells))
    );
  it('GUARD: he turned value-only: calls become folds; he turned bluffer: folds become calls; no raise is produced', () => {
    for (const [cells, receipt, to] of [
      [TURNED_VALUE, OWN_BOTH_FOLDED, 'fold'],
      [TURNED_BLUFF, OWN_BOTH_CALLED, 'call'],
    ] as const) {
      const off = run(false, cells);
      const on = run(true, cells);
      let changed = 0;
      for (let i = 0; i < states.length; i++) {
        const a = off[i]!.value.action;
        const b = on[i]!.value.action;
        const fired = on[i]!.fired;
        if (a !== b) {
          changed++;
          expect(to === 'fold' ? ['fold'] : ['call', 'all_in']).toContain(b);
          expect(fired.has(receipt)).toBe(true);
        } else {
          expect(fired.has(OWN_BOTH_FOLDED) || fired.has(OWN_BOTH_CALLED)).toBe(false);
        }
        if (fired.has(OWN_BOTH_FOLDED) || fired.has(OWN_BOTH_CALLED))
          expect(fired.has(OWN_BOTH_READ)).toBe(true);
      }
      expect(changed).toBeGreaterThan(0);
    }
  }, 600_000);
  it('a player who did not change: no decision changes', () => {
    const cells = recordCells(200, 0.62, 40, 0.62);
    const off = run(false, cells);
    const on = run(true, cells);
    for (let i = 0; i < states.length; i++) expect(on[i]!.value.action).toBe(off[i]!.value.action);
  }, 600_000);
  it('option off: never read', () => {
    for (const r of run(false, TURNED_VALUE)) expect(r.fired.has(OWN_BOTH_READ)).toBe(false);
  }, 600_000);
  it('the option draws nothing from the strategy stream: the stream ends where option-off ends it', () => {
    for (const s of states.slice(0, 60)) {
      seedFastRandom(12345);
      decideOwnBoth(s, OWN_BOTH_BASE, false, TURNED_VALUE);
      const off = saveFastRandom();
      seedFastRandom(12345);
      decideOwnBoth(s, OWN_BOTH_ON, false, TURNED_VALUE);
      expect(saveFastRandom()).toBe(off);
    }
  }, 600_000);
});
