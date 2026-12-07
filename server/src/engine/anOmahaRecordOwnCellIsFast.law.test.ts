/**
 * LAW: THE RECORD'S OWN-CELL REFERENCE IS CHEAP (PLO-OWNER lead-13 worker KEYTYPE 2026-12-03, omahaRecordReadsItsOwnCell).
 * Where a price reads a bettor's record, the option adds one population-row cell read beside the record cell already
 * read and a few arithmetic operations. Measured on the real decisions of the record key fixture where the option's
 * receipt fires, the engine's own decide, on against off, with src/testing/relativeCost.ts (never a raw wall-clock
 * ratio): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { ownCellDecide, ownCellNodes } from './aRecordOwnCell.test-support.js';

const RATIO = 3;
const MIN_APPLICABLE = 12;

describe("LAW: the record's own-cell reference is cheap where it applies", () => {
  const applicable = ownCellNodes().filter((n) =>
    ownCellDecide(n, 'recordsOwn', [1]).receipts.includes('omaha_record_own_cell_read')
  );

  it('the measured decisions are ones the option applies to', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  it('on costs a bounded multiple of off', () => {
    const cost = measureRelativeCost(
      () => {
        for (const n of applicable) ownCellDecide(n, 'recordsOwn', [1]);
      },
      () => {
        for (const n of applicable) ownCellDecide(n, 'records', [1]);
      },
      { warmupRounds: 1, rounds: 3 }
    );
    console.info(
      `[record own cell] ${applicable.length} decisions: ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
    );
    expect(cost.ratio).toBeLessThan(RATIO);
  }, 300_000);
});
