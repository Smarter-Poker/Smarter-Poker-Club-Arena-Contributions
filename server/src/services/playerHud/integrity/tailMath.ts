/**
 * INTEGRITY SIGNALS: THE TAIL PROBABILITIES (2026-12-03, lane INTEGRITY-SIGNALS).
 *
 * Three pure functions the pair and solo signals share. No clock, no random source, no input or output: the same
 * numbers in always give the same number out.
 *
 *   binomialLowerTail(k, n, p)   P(X <= k) for X ~ Binomial(n, p), exact (summed in log space, so a large n does
 *                                not underflow to zero)
 *   binomialUpperTail(k, n, p)   P(X >= k), by the mirror identity
 *   chiSquare4LowerTail(x)       P(Q <= x) for Q ~ chi-square with 4 degrees of freedom, closed form:
 *                                1 - exp(-x/2) * (1 + x/2)
 */

const validTrial = (k: number, n: number, p: number): boolean =>
  Number.isInteger(k) && Number.isInteger(n) && n >= 0 && Number.isFinite(p) && p >= 0 && p <= 1;

/** log(exp(a) + exp(b)) without leaving log space */
function logAdd(a: number, b: number): number {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const hi = Math.max(a, b);
  return hi + Math.log1p(Math.exp(Math.min(a, b) - hi));
}

/** P(X <= k), X ~ Binomial(n, p). NaN when the arguments are not a trial count, a hit count and a probability. */
export function binomialLowerTail(k: number, n: number, p: number): number {
  if (!validTrial(k, n, p)) return Number.NaN;
  if (k < 0) return 0;
  if (k >= n) return 1;
  if (p === 0) return 1;
  if (p === 1) return 0;
  const logOdds = Math.log(p) - Math.log1p(-p);
  let logPmf = n * Math.log1p(-p);
  let logSum = logPmf;
  for (let i = 0; i < k; i++) {
    logPmf += Math.log((n - i) / (i + 1)) + logOdds;
    logSum = logAdd(logSum, logPmf);
  }
  return Math.min(1, Math.exp(logSum));
}

/** P(X >= k), X ~ Binomial(n, p). */
export function binomialUpperTail(k: number, n: number, p: number): number {
  if (!validTrial(k, n, p)) return Number.NaN;
  return binomialLowerTail(n - k, n, 1 - p);
}

/** P(Q <= x), Q ~ chi-square with 4 degrees of freedom. NaN for a negative or non-finite x. */
export function chiSquare4LowerTail(x: number): number {
  if (!Number.isFinite(x) || x < 0) return Number.NaN;
  const h = x / 2;
  const e = Math.exp(-h);
  // 1 - e - h * e, written so a small x keeps its digits
  return Math.max(0, Math.min(1, -Math.expm1(-h) - h * e));
}

/** "1 in 1,250" for a probability; the wording every reason uses. */
export function oneIn(chance: number): string {
  if (!(chance > 0)) return 'less than 1 in 1,000,000,000';
  if (chance >= 0.5) return 'about 1 in 2 or more often';
  const n = Math.round(1 / chance);
  if (n > 1_000_000_000) return 'less than 1 in 1,000,000,000';
  return `about 1 in ${n.toLocaleString('en-US')}`;
}

/** "12.5%" from hits and opportunities ("no sample" when there are none). */
export function percent(hits: number, opportunities: number): string {
  if (!(opportunities > 0)) return 'no sample';
  return `${((100 * hits) / opportunities).toFixed(1)}%`;
}
