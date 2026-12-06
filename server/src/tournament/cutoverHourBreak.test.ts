import { describe, expect, it } from 'vitest';
import { synchronizedBreakCallAt } from './cutoverHourBreak.js';

const BREAK = 5 * 60_000;
const NOW = Date.parse('2026-12-06T18:55:00.000Z');

describe('synchronizedBreakCallAt', () => {
  it('calls the last hand at :55 when no maintenance break is armed', () => {
    expect(synchronizedBreakCallAt(NOW, Number.POSITIVE_INFINITY, BREAK)).toBe(NOW);
  });
  it('defers to the maintenance last hand when it falls inside this break', () => {
    expect(synchronizedBreakCallAt(NOW, 3 * 60_000, BREAK)).toBe(NOW + 3 * 60_000);
  });
  it('keeps :55 when the maintenance break belongs to a later hour', () => {
    expect(synchronizedBreakCallAt(NOW, 63 * 60_000, BREAK)).toBe(NOW);
    expect(synchronizedBreakCallAt(NOW, BREAK + 1, BREAK)).toBe(NOW);
  });
  it('calls now when the maintenance last hand is already due', () => {
    expect(synchronizedBreakCallAt(NOW, 0, BREAK)).toBe(NOW);
    expect(synchronizedBreakCallAt(NOW, Number.NaN, BREAK)).toBe(NOW);
  });
});
