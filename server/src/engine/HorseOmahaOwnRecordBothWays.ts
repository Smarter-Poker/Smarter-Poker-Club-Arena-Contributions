/**
 * THE BETTOR'S RECENT SHOWN RECORD PRICES THE CALL BOTH WAYS (omahaFacingBetOwnRecordPricesBothWays, default OFF).
 * Designed by PLO-OWNER lead-15 (PLO2SIDE15, 2026-12-06, never graded); rebuilt on main's recent layer and one record
 * by lead-16 worker regime-read (2026-12-08). PLO4/PLO5 cash, HEADS-UP, a Horse facing the bettor's first wager on
 * the turn or river (one rule for every bettor: nothing is keyed on person against Horse). Multiway and raises are out of scope (the multiway price reads a field cell, not the one bettor; the
 * people prior reads no record for a raise).
 *
 * WHY. Every per-opponent read added to the Omaha facing-bet price after the Nov 27 over-fold order can only turn a
 * fold into a call (the register below), and the base read (omahaPeoplePriorRecordRatio) weighs every shown bet of the
 * row alike: 72 hours at weight 1 (OMAHA_BET_READ_DECAY = 1), or his lifetime when the one record is installed. A
 * bettor whose recent bets turned value-heavy is priced on his older, bluffier bets and nothing can turn the call
 * into a fold (2026-12-04 23:56Z on; docs/horse-root-causes.d).
 *
 * WHAT. His first-bet cells on the turn and river read twice through ONE accessor
 * (HorseOmahaBetRead.omahaOwnRecentRecordOf): FULL = the row every price reads, RECENT = the recent layer that store
 * already keeps, aged to the decision's own time; OLD = FULL - RECENT. No new store. Each side is observed non-value
 * bets O over the bets people's cell of each bet's street and size expects E. Prior: Gamma, OWN_RECORD_PRIOR_K
 * pseudo-expected bets at people's own mean O/E (OWN_RECORD_PEOPLE_OE; lead-15 M1, measured on 1,645 shown person
 * bets). Two hypotheses at prior odds OWN_RECORD_CHANGE_PRIOR: NO CHANGE (one ratio produced OLD and RECENT) and
 * CHANGE (RECENT has its own ratio). Their Gamma-Poisson marginal likelihoods give the weight of CHANGE; his current
 * ratio is the mixture of the two posteriors (no change: all his bets; change: his recent bets alone). The band is the
 * mixture mean -/+ OWN_RECORD_BAND_SD mixture standard deviations: thin or ambiguous evidence widens it, so the
 * option acts less. No count floor, no step, no draw, nothing keyed to an identity.
 *
 * THE SCALE. The served price reads his record in ITS cell (street x size x line, the cell's own reference); this
 * pooled turn+river ratio is in another unit, so the two are never compared. What the band says about the served
 * price is only how far his current ratio has moved from the ratio ALL his bets give: scaleLo / scaleHi = the band
 * over the no-change posterior mean (1 = no change). A bettor who did not change has 1 inside his band.
 *
 * THE DECISION (HorseLogic omahaFacingBetEvCount): a served call becomes a fold only where the WHOLE served price,
 * re-run with his record's ratio multiplied by scaleHi, still folds; a served fold becomes a call only where it calls
 * at scaleLo; otherwise the served decision stands. Never a raise.
 */
export const OWN_RECORD_PRIOR_K = 8;
export const OWN_RECORD_PEOPLE_OE = 1.092;
export const OWN_RECORD_BAND_SD = 1;
/** prior probability that his recent bets come from another ratio than his older ones (1:1, declared before the grade) */
export const OWN_RECORD_CHANGE_PRIOR = 0.5;
/** the pot share each learner size bucket is read at in the people cell (the learner keeps the bucket, not the size) */
export const OWN_RECORD_BUCKET_POT: Readonly<Record<string, number>> = Object.freeze({
  small: 0.4,
  mid: 0.66,
  big: 1.0,
});

/** One cell of his record read twice (the shape of HorseOmahaBetRead.OmahaOwnRecentCell). */
export interface OwnRecordCellPair {
  readonly street: 'turn' | 'river';
  readonly bucket: string;
  readonly full: { readonly shown: number; readonly value: number };
  readonly recent: { readonly shown: number; readonly value: number };
}

export interface OwnRecordBand {
  /** his ratio to people (1 = people's own mean) and its band */
  theta: number;
  lo: number;
  hi: number;
  /** the band over the ratio his whole record gives (1 = no change): what multiplies the served record ratio */
  scaleLo: number;
  scaleHi: number;
  /** posterior weight of CHANGE (his recent bets have their own ratio) */
  pChange: number;
  /** observed non-value and expected bets: recent, older */
  oRecent: number;
  eRecent: number;
  oOld: number;
  eOld: number;
  /** his shown bets read (full row), and the recent layer's effective shown bets */
  shown: number;
  shownRecent: number;
}

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
  1.5056327351493116e-7,
];
/** ln Gamma(x) for x > 0 (Lanczos, g = 7). Pure. */
export function ownRecordLnGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - ownRecordLnGamma(1 - x);
  const y = x - 1;
  let a = LANCZOS[0]!;
  const t = y + 7.5;
  for (let i = 1; i < 9; i++) a += LANCZOS[i]! / (y + i);
  return 0.5 * Math.log(2 * Math.PI) + (y + 0.5) * Math.log(t) - t + Math.log(a);
}

const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);

/**
 * His ratio band from his cells; `peopleShareOf(street, pot)` is the people cell's non-value share (the reference
 * omahaPeoplePriorRecordRatio reads). Null with no bet the people cell prices. Pure.
 */
export function omahaOwnRecordBand(
  cells: readonly OwnRecordCellPair[],
  peopleShareOf: (street: 'turn' | 'river', pot: number) => number | null
): OwnRecordBand | null {
  let oR = 0;
  let eR = 0;
  let oO = 0;
  let eO = 0;
  let shown = 0;
  let shownRecent = 0;
  for (const c of cells) {
    const ref = peopleShareOf(c.street, OWN_RECORD_BUCKET_POT[c.bucket] ?? 1);
    if (ref === null || !(ref > 0) || !(ref < 1)) continue;
    const fN = num(c.full.shown);
    if (!(fN > 0)) continue;
    const fNv = fN - Math.min(fN, num(c.full.value));
    const rN = Math.min(fN, num(c.recent.shown));
    const rNv = Math.min(fNv, rN - Math.min(rN, num(c.recent.value)));
    oR += rNv;
    eR += rN * ref;
    oO += fNv - rNv;
    eO += (fN - rN) * ref;
    shown += fN;
    shownRecent += rN;
  }
  if (!(eR + eO > 0)) return null;
  const k = OWN_RECORD_PRIOR_K;
  const m0 = OWN_RECORD_PEOPLE_OE;
  const a = k * m0;
  // ln of the Gamma-Poisson marginal of O observed over E expected (the factors both hypotheses share are dropped)
  const lnG = (o: number, e: number): number =>
    ownRecordLnGamma(a + o) - ownRecordLnGamma(a) + a * Math.log(k) - (a + o) * Math.log(k + e);
  const lnNoChange = lnG(oR + oO, eR + eO);
  const lnChange = lnG(oR, eR) + lnG(oO, eO);
  const pi = OWN_RECORD_CHANGE_PRIOR;
  const pChange = 1 / (1 + ((1 - pi) / pi) * Math.exp(lnNoChange - lnChange));
  const mean0 = (a + oR + oO) / (k + eR + eO);
  const var0 = (a + oR + oO) / ((k + eR + eO) * (k + eR + eO));
  const mean1 = (a + oR) / (k + eR);
  const var1 = (a + oR) / ((k + eR) * (k + eR));
  const mean = (1 - pChange) * mean0 + pChange * mean1;
  const variance = Math.max(
    0,
    (1 - pChange) * (var0 + mean0 * mean0) + pChange * (var1 + mean1 * mean1) - mean * mean
  );
  const sd = Math.sqrt(variance);
  return {
    theta: mean / m0,
    lo: Math.max(0, mean - OWN_RECORD_BAND_SD * sd) / m0,
    hi: (mean + OWN_RECORD_BAND_SD * sd) / m0,
    scaleLo: Math.max(0, mean - OWN_RECORD_BAND_SD * sd) / mean0,
    scaleHi: (mean + OWN_RECORD_BAND_SD * sd) / mean0,
    pChange,
    oRecent: oR,
    eRecent: eR,
    oOld: oO,
    eOld: eO,
    shown,
    shownRecent,
  };
}

/** The two-way answer: 'fold' / 'call' where the record's whole band agrees, null where the decision stands. Pure. */
export function omahaOwnRecordBothWaysAnswer(
  served: boolean,
  callsAtHi: boolean | null,
  callsAtLo: boolean | null
): 'fold' | 'call' | null {
  if (served && callsAtHi === false) return 'fold';
  if (!served && callsAtLo === true) return 'call';
  return null;
}

/**
 * THE ONE-WAY REGISTER (law anOmahaFacingBetReadIsTwoWayOrDeclared): every per-opponent read in the Omaha turn/river
 * facing-bet price (HorseLogic omahaFacingBetEvCount) that can only turn a fold into a call, by its variable, with the
 * reason it stays one-way. A new one-way gate without an entry, or an entry whose gate is gone, fails the law.
 */
export const OMAHA_FACING_BET_ONE_WAY_READS: Readonly<Record<string, string>> = Object.freeze({
  riverFreqRead:
    'omahaRiverBetPriorReadsHisFrequency (#12305, Nov 28, fold repair under the over-fold order; ON): graded only on the folds it turns into calls; the two-way price of his own record is omahaFacingBetOwnRecordPricesBothWays',
  riverLineRead:
    'omahaRiverCheckedTurnBetReadsHisLineFrequency (#12441, Nov 30, fold repair; OFF): graded only on the folds it turns into calls; two-way: omahaFacingBetOwnRecordPricesBothWays',
  withPot:
    "omahaTurnBetPriorIsPotTypeSplit (T, shadow): the re-raised pot's turn cell is people-only (no per-bettor input); graded as a fold repair",
});
