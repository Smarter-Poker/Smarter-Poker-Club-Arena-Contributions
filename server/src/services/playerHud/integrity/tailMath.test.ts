import { describe, expect, it } from 'vitest';
import {
  binomialLowerTail,
  binomialUpperTail,
  chiSquare4LowerTail,
  oneIn,
  percent,
} from './tailMath.js';

describe('integrity tail probabilities', () => {
  it('the binomial lower tail matches values summed exactly elsewhere', () => {
    // independent values: sum of comb(n, i) p^i (1-p)^(n-i), computed with exact integer binomials
    expect(binomialLowerTail(0, 90, 0.08)).toBeCloseTo(0.0005506865395042196, 15);
    expect(binomialLowerTail(0, 80, 0.08)).toBeCloseTo(0.0012677283066568675, 15);
    expect(binomialLowerTail(9, 30, 0.6)).toBeCloseTo(0.0008563919557253047, 14);
    expect(binomialLowerTail(10, 40, 0.5)).toBeCloseTo(0.0011107168866146822, 14);
  });

  it('the upper tail is the mirror of the lower tail', () => {
    expect(binomialUpperTail(18, 20, 0.5)).toBeCloseTo(0.00020122528076171875, 15);
    expect(binomialUpperTail(20, 24, 0.5)).toBeCloseTo(0.000771939754486084, 15);
    expect(binomialUpperTail(31, 40, 0.5)).toBeCloseTo(0.00033977412749663927, 14);
    expect(binomialUpperTail(0, 10, 0.3)).toBe(1);
  });

  it('edges: nothing below zero, everything at n, a certain or impossible event', () => {
    expect(binomialLowerTail(-1, 10, 0.5)).toBe(0);
    expect(binomialLowerTail(10, 10, 0.5)).toBe(1);
    expect(binomialLowerTail(3, 10, 0)).toBe(1);
    expect(binomialLowerTail(3, 10, 1)).toBe(0);
    expect(binomialUpperTail(10, 10, 1)).toBe(1);
    expect(binomialLowerTail(1.5, 10, 0.5)).toBeNaN();
    expect(binomialLowerTail(1, 10, 1.2)).toBeNaN();
  });

  it('a very large sample does not underflow to zero or overflow past one', () => {
    const t = binomialLowerTail(25_000, 100_000, 0.25);
    expect(t).toBeGreaterThan(0.49);
    expect(t).toBeLessThan(0.52);
    expect(binomialLowerTail(20_000, 100_000, 0.25)).toBeGreaterThanOrEqual(0);
    expect(binomialLowerTail(20_000, 100_000, 0.25)).toBeLessThan(1e-200);
  });

  it('the chi-square lower tail with 4 degrees of freedom is its closed form', () => {
    expect(chiSquare4LowerTail(0)).toBe(0);
    // 1 - exp(-1) * 2
    expect(chiSquare4LowerTail(2)).toBeCloseTo(1 - 2 * Math.exp(-1), 15);
    // the median of chi-square(4)
    expect(chiSquare4LowerTail(3.356694)).toBeCloseTo(0.5, 6);
    // the upper 5% point
    expect(chiSquare4LowerTail(9.487729)).toBeCloseTo(0.95, 6);
    expect(chiSquare4LowerTail(-1)).toBeNaN();
    expect(chiSquare4LowerTail(Number.POSITIVE_INFINITY)).toBeNaN();
  });

  it('wording helpers', () => {
    expect(oneIn(0.0008)).toBe('about 1 in 1,250');
    expect(oneIn(0)).toBe('less than 1 in 1,000,000,000');
    expect(oneIn(1e-12)).toBe('less than 1 in 1,000,000,000');
    expect(oneIn(0.7)).toBe('about 1 in 2 or more often');
    expect(percent(1, 8)).toBe('12.5%');
    expect(percent(0, 0)).toBe('no sample');
  });
});
