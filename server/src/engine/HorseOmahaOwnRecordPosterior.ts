/**
 * HIS LAST SHOWN BETS' POSTERIOR PRICES THE CALL BOTH WAYS (omahaFacingBetOwnRecordPosteriorPrices, default OFF).
 * Version 2 of omahaFacingBetOwnRecordPricesBothWays (HorseOmahaOwnRecordBothWays, a graded record that changed no
 * decision); lead-16 worker regime-v2, 2026-12-08. PLO4/PLO5 cash, HEADS-UP, a Horse facing a bettor's first wager on
 * the turn or river (one rule for every bettor). Multiway and raises are out of scope (the multiway price reads a field
 * cell, not the one bettor; the people prior reads no record for a raise).
 *
 * WHY VERSION 1 COULD NOT ACT. Its evidence was the store's decayed recent layer (about 13 effective shown bets), its
 * current ratio a 1:1 change / no-change mixture, and it acted only where a one-SD band around that mixture excluded
 * his whole-record ratio. The mixture's spread already holds the gap between the two hypotheses, so the band left 1
 * only when the weight of "he changed" was well above 0.5; the 1:1 prior and 13 bets never got it there (4,619 reads,
 * none excluded 1; docs/horse-root-causes.d).
 *
 * WHAT. Three changes, nothing else:
 * 1. A COUNT-BASED recent layer: his last OMAHA_OWN_SHOWN_RING (40) shown turn/river first bets, each at full weight,
 *    kept in order in the store's own fast row (HorseOmahaBetRead.omahaOwnShownRecordOf, the one accessor).
 * 2. NO MIXTURE: his current ratio has a Gamma posterior whose prior is his OLDER ratio (his bets outside the ring,
 *    themselves shrunk to people's measured O/E with OWN_RECORD_PRIOR_K) carried at OWN_POSTERIOR_K pseudo-expected
 *    bets, updated by the ring alone: shape = K * rOld + O_ring, rate = K + E_ring.
 * 3. THE DECISION RULE IS ON THE POSTERIOR: s = theta / rAll (rAll: the ratio all his bets give, 1 = no change). The
 *    served call folds only when P(calling loses) >= OWN_POSTERIOR_Q, i.e. the whole served price re-run with his
 *    record's ratio times the Q-quantile of s still folds; the served fold calls only when P(calling wins) >= Q, i.e.
 *    the price re-run at the (1 - Q)-quantile calls. The price is monotone in his share, so the two statements are
 *    the same; one re-run, never two. An empty ring gives no posterior (the decision stands, nothing is re-run).
 * O = observed shown non-value bets, E = the people cell's non-value share of each bet's street and size, summed
 * (version 1's arithmetic and reference). No count floor, no step, no draw, nothing keyed to an identity.
 */
import {
  OWN_RECORD_BUCKET_POT,
  OWN_RECORD_PEOPLE_OE,
  OWN_RECORD_PRIOR_K,
  ownRecordLnGamma,
} from './HorseOmahaOwnRecordBothWays.js';

/** pseudo-expected bets his older ratio carries as the prior of his current one (version 1's K, not tuned) */
export const OWN_POSTERIOR_K = 8;
/** the posterior probability the served decision must be losing before it is moved (2:1 odds) */
export const OWN_POSTERIOR_Q = 2 / 3;
/** bisection steps of the Gamma quantile (fixed: the answer is a pure function of its inputs) */
export const OWN_POSTERIOR_QUANTILE_STEPS = 60;

export interface OwnPosteriorRecord {
  readonly full: ReadonlyArray<{
    readonly street: 'turn' | 'river';
    readonly bucket: string;
    readonly shown: number;
    readonly value: number;
  }>;
  readonly ring: ReadonlyArray<{
    readonly street: 'turn' | 'river';
    readonly bucket: string;
    readonly value: boolean;
  }>;
}

export interface OwnPosterior {
  /** the scale's (1 - Q)- and Q-quantiles: what multiplies the served record ratio at each edge (1 = no change) */
  scaleLo: number;
  scaleHi: number;
  /** posterior mean of the scale */
  scale: number;
  shape: number;
  rate: number;
  /** his older ratio, the ratio all his bets give (people's mean = OWN_RECORD_PEOPLE_OE) */
  rOld: number;
  rAll: number;
  /** the ring: bets read, observed non-value, expected non-value; older bets: observed, expected */
  ringN: number;
  oRing: number;
  eRing: number;
  oOld: number;
  eOld: number;
}

/** Regularized lower incomplete gamma P(a, x), a > 0, x >= 0 (series / continued fraction). Pure. */
export function ownPosteriorGammaP(a: number, x: number): number {
  if (!(a > 0) || !(x > 0)) return 0;
  const lnPre = a * Math.log(x) - x - ownRecordLnGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n < 500; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-15) break;
    }
    return Math.min(1, Math.max(0, sum * Math.exp(lnPre)));
  }
  // continued fraction for Q(a, x) (modified Lentz)
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.min(1, Math.max(0, 1 - Math.exp(lnPre) * h));
}

/** The p-quantile of Gamma(shape, rate): fixed-step bisection on P. Pure. */
export function ownPosteriorGammaQuantile(shape: number, rate: number, p: number): number {
  if (!(shape > 0) || !(rate > 0) || !(p > 0) || !(p < 1)) return NaN;
  const mean = shape / rate;
  let lo = 0;
  let hi = mean + (40 * Math.sqrt(shape)) / rate + 1 / rate;
  for (let i = 0; i < OWN_POSTERIOR_QUANTILE_STEPS; i++) {
    const mid = (lo + hi) / 2;
    if (ownPosteriorGammaP(shape, mid * rate) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);

/**
 * His current-ratio posterior from his whole record and his ring; `peopleShareOf(street, pot)` is the people cell's
 * non-value share (version 1's reference reader). Null with an empty ring or no bet the people cell prices. Pure.
 */
export function omahaOwnRecordPosterior(
  rec: OwnPosteriorRecord,
  peopleShareOf: (street: 'turn' | 'river', pot: number) => number | null
): OwnPosterior | null {
  const refOf = (st: 'turn' | 'river', bucket: string): number | null => {
    const r = peopleShareOf(st, OWN_RECORD_BUCKET_POT[bucket] ?? 1);
    return r !== null && r > 0 && r < 1 ? r : null;
  };
  let oAll = 0;
  let eAll = 0;
  for (const c of rec.full) {
    const ref = refOf(c.street, c.bucket);
    const n = num(c.shown);
    if (ref === null || !(n > 0)) continue;
    oAll += n - Math.min(n, num(c.value));
    eAll += n * ref;
  }
  let oRing = 0;
  let eRing = 0;
  let ringN = 0;
  for (const b of rec.ring) {
    const ref = refOf(b.street, b.bucket);
    if (ref === null) continue;
    ringN++;
    if (b.value !== true) oRing++;
    eRing += ref;
  }
  if (ringN === 0 || !(eRing > 0)) return null;
  const k0 = OWN_RECORD_PRIOR_K;
  const m0 = OWN_RECORD_PEOPLE_OE;
  const oOld = Math.max(0, oAll - oRing);
  const eOld = Math.max(0, eAll - eRing);
  const rOld = (k0 * m0 + oOld) / (k0 + eOld);
  const rAll = (k0 * m0 + oOld + oRing) / (k0 + eOld + eRing);
  const shape = OWN_POSTERIOR_K * rOld + oRing;
  const rate = OWN_POSTERIOR_K + eRing;
  const qHi = ownPosteriorGammaQuantile(shape, rate, OWN_POSTERIOR_Q);
  const qLo = ownPosteriorGammaQuantile(shape, rate, 1 - OWN_POSTERIOR_Q);
  if (!Number.isFinite(qHi) || !Number.isFinite(qLo) || !(rAll > 0)) return null;
  return {
    scaleLo: qLo / rAll,
    scaleHi: qHi / rAll,
    scale: shape / rate / rAll,
    shape,
    rate,
    rOld,
    rAll,
    ringN,
    oRing,
    eRing,
    oOld,
    eOld,
  };
}

/** The served decision moves only where its edge says so: served call + folds at scaleHi -> 'fold'; served fold +
 *  calls at scaleLo -> 'call'; otherwise null (the decision stands). Pure. */
export function omahaOwnRecordPosteriorAnswer(
  served: boolean,
  callsAtEdge: boolean | null
): 'fold' | 'call' | null {
  if (callsAtEdge === null) return null;
  if (served && callsAtEdge === false) return 'fold';
  if (!served && callsAtEdge === true) return 'call';
  return null;
}
