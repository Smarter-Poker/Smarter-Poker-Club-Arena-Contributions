/**
 * THE BETTOR'S WAGER FREQUENCY PRICES THE CALL (opponentWagerFrequencyPricesTheCall; PLO-OWNER lead-14 lane AGGREAD,
 * 2026-12-04). Pure arithmetic: no telemetry, no store, no draw. The caller passes his public counts (read here from
 * the decision's OPPONENT-HUD packet) and the existing price's own shares.
 *
 * OWNER (5:03 PM Dec 3): players come in, win right away with pure aggression and leave; Horses must answer the same
 * way from the first bet.
 *
 * WHY. Every per-opponent number that reaches a facing-wager call is built from evidence a pure aggressor never gives:
 * the people priors read his SHOWN wagers only (a wager the Horses fold to is never shown, so the read locks itself),
 * the one frequency read (omahaRiverBetPriorReadsHisFrequency) is PLO heads-up river bets and fold -> call only, no
 * decision read counts his raises of a bet, and the exploit counters engage at 15-28 hands against the HORSE envelope
 * (never at 70-80% in PLO short / heads-up). His wager FREQUENCY is public at every opportunity, shown or not.
 *
 * THE RECORD. His lifetime public counts from the decision's HUD packet (OpponentHudStore: one main-thread store for
 * every decision worker, applied on the accepted hand, shipped inside each decision request; no mirror, no window):
 * first wagers per opportunity on an unopened street after a check to him ('stab') or first to act ('lead'), by
 * players live ('hu' / 'mw'), and raises per bet faced (<s>.rBet). Counted from his first opportunity, bets the Horses
 * folded to included. No profile in the packet = no opportunities (people's rate with its full spread).
 *
 * THE BRIDGE (empirical Bayes, two-sided). His rate is shrunk to people's rate f0 on that street / line / players by K
 * pseudo-opportunities, K the MEASURED between-people prior strength (beta-binomial moments, people only, Nov 4-19
 * 2026, 19,846 people-present cash hands, l14-aggread/out/fit-pre.json: first wagers 14.6, raises 41.6). Value hands
 * reach the spot at people's rate, v = f0 (1 - q0) (q0 = the price's people non-value share), so his non-value share is
 * q = 1 - v / rate. ASSUMPTION, stated: his wagers beyond people's rate are non-value and his missing wagers were
 * value he would have bet; a high-rate bettor who is ALSO nut-heavy breaks it (graded explicitly: the sim's
 * value-honest newcomer at 80-100%). The band is his rate one posterior sd either side (uncertainty from his own
 * count), combined with the sampling error of his shown record; his shown wagers still dominate as they arrive (the
 * frequency is the prior MEAN of the record, at the price's own pseudo-bets). No hand-count step anywhere: the
 * posterior moves on his first opportunity, only as far as its sd allows.
 *
 * THE VERDICT. CALL iff the EV at the band edge least favourable to a call is > 0; FOLD iff the EV at the most
 * favourable edge is < 0; else the decision stands. Never a bet or a raise.
 *
 * NLH2SIDE (holdemFacingWagerIsPricedBothWays, separate lane): the band is exported (opponentWagerFrequencyPriorMeans)
 * so that price can read the same rate; with both ON each runs on its own path and this option, hooked after it,
 * decides only where its own band is decisive.
 */

/** People's first-wager / raise rate by family.street.line.players: [rate, opportunities] (fit-pre). */
export const OWF_PEOPLE_RATE: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  'nlh.t.stab.hu': [0.4583, 240],
  'nlh.t.stab.mw': [0.1923, 104],
  'nlh.t.lead.hu': [0.2328, 378],
  'nlh.t.lead.mw': [0.321, 81],
  'nlh.t.rBet': [0.0764, 445],
  'nlh.r.stab.hu': [0.3, 190],
  'nlh.r.stab.mw': [0.3729, 59],
  'nlh.r.lead.hu': [0.3392, 286],
  'nlh.r.lead.mw': [0.3714, 35],
  'nlh.r.rBet': [0.1053, 228],
  'plo4.t.stab.hu': [0.4338, 438],
  'plo4.t.stab.mw': [0.3974, 229],
  'plo4.t.lead.hu': [0.2882, 694],
  'plo4.t.lead.mw': [0.3125, 208],
  'plo4.t.rBet': [0.0734, 1131],
  'plo4.r.stab.hu': [0.3759, 407],
  'plo4.r.stab.mw': [0.2821, 117],
  'plo4.r.lead.hu': [0.3475, 495],
  'plo4.r.lead.mw': [0.1625, 80],
  'plo4.r.rBet': [0.0814, 528],
  'plo5.t.stab.hu': [0.4857, 525],
  'plo5.t.stab.mw': [0.357, 577],
  'plo5.t.lead.hu': [0.3243, 1221],
  'plo5.t.lead.mw': [0.3019, 371],
  'plo5.t.rBet': [0.0829, 1724],
  'plo5.r.stab.hu': [0.4135, 445],
  'plo5.r.stab.mw': [0.1601, 281],
  'plo5.r.lead.hu': [0.3341, 838],
  'plo5.r.lead.mw': [0.1831, 142],
  'plo5.r.rBet': [0.0682, 836],
});
/** Measured between-people prior strength (pseudo-opportunities) of first wagers and of raises. */
export const OWF_PRIOR_OPPS_FIRST = 14.6;
export const OWF_PRIOR_OPPS_RAISE = 41.6;
/** Measured people prior strengths of the NLH maniac reads (fit-pre, people only): PFR / 3-bet by table size. */

export type OwfLine = 'stab' | 'lead' | 'raise';
export interface OwfRecord {
  /** HUD statistic id read, e.g. 't.stab.hu' or 'r.rBet' */
  stat: string;
  opps: number;
  wagers: number;
}
export interface OwfBridge {
  stat: string;
  opps: number;
  wagers: number;
  /** people's rate and the pseudo-opportunities behind it */
  f0: number;
  k: number;
  /** his posterior rate and its sd */
  rate: number;
  sd: number;
  /** non-value share implied by the rate, and by the rate one sd either side */
  q: number;
  qLo: number;
  qHi: number;
}

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** The HUD statistic id for a wager: street t|r, line, players. */
export function owfStatOf(street: 'turn' | 'river', line: OwfLine, players: 'hu' | 'mw'): string {
  const s = street === 'turn' ? 't' : 'r';
  return line === 'raise' ? `${s}.rBet` : `${s}.${line}.${players}`;
}

/** The two-sided bridge from his counts to his non-value share; null when the cell is not measured or q0 unusable. */
export function owfBridge(
  family: string,
  record: OwfRecord,
  q0: number | null | undefined
): OwfBridge | null {
  const cell = OWF_PEOPLE_RATE[`${family}.${record.stat}`];
  if (!cell || !fin(q0) || !(q0 > 0) || !(q0 < 1)) return null;
  const f0 = cell[0];
  const k = /rBet$/.test(record.stat) ? OWF_PRIOR_OPPS_RAISE : OWF_PRIOR_OPPS_FIRST;
  const opps = fin(record.opps) && record.opps > 0 ? record.opps : 0;
  const wagers = fin(record.wagers) ? Math.max(0, Math.min(opps, record.wagers)) : 0;
  const a = wagers + k * f0;
  const b = opps - wagers + k * (1 - f0);
  const rate = a / (a + b);
  const sd = Math.sqrt((rate * (1 - rate)) / (a + b + 1));
  const qOf = (r: number): number => clamp01(1 - ((1 - q0) * f0) / Math.max(1e-6, r));
  return {
    stat: record.stat,
    opps,
    wagers,
    f0,
    k,
    rate,
    sd,
    q: qOf(rate),
    qLo: qOf(Math.max(1e-6, rate - sd)),
    qHi: qOf(Math.min(1, rate + sd)),
  };
}

/**
 * The prior MEANS of his record's non-value rate that the price is evaluated at (mean, least and most favourable to a
 * call). `shown` / `nonValue` = his shown record (0 with none), `kShown` = the price's own pseudo-bets behind it.
 * The record's rate is w m + (1 - w) v, w = kShown / (kShown + shown); its sd combines the bridge's (w x) and the
 * shown record's sampling error ((1 - w) sqrt(v (1 - v) / shown)); the edges are mapped back to prior means.
 */
export function opponentWagerFrequencyPriorMeans(
  br: OwfBridge,
  shown: number,
  nonValue: number,
  kShown: number
): { mean: number; lo: number; hi: number } {
  const s = fin(shown) && shown > 0 ? shown : 0;
  const w = kShown / (kShown + s);
  const v = s > 0 ? clamp01((fin(nonValue) ? nonValue : 0) / s) : 0;
  const shownSd = s > 0 ? (1 - w) * Math.sqrt((v * (1 - v)) / s) : 0;
  const dn = Math.hypot(w * (br.q - br.qLo), shownSd);
  const up = Math.hypot(w * (br.qHi - br.q), shownSd);
  return { mean: br.q, lo: br.q - dn / w, hi: br.q + up / w };
}

/** The verdict from the EV at the two edges: 'call' iff both > 0, 'fold' iff both < 0, else null (stands). */
export function owfVerdict(evLo: number | null, evHi: number | null): 'call' | 'fold' | null {
  if (!fin(evLo) || !fin(evHi)) return null;
  if (Math.min(evLo, evHi) > 0) return 'call';
  if (Math.max(evLo, evHi) < 0) return 'fold';
  return null;
}

/** NLH shares with people's non-top share moved to `priorMean` as the prior of his record (k pseudo-bets, shown s):
 *  share'_i = own_i + k / (k + s) x (P'_i - P_i), P' = people's shares rescaled to non-top priorMean. */
export function owfHoldemShares(
  own: readonly number[],
  people: readonly number[],
  topRegions: number,
  k: number,
  shown: number,
  priorMean: number
): number[] {
  let pt = 0;
  for (let i = 0; i < topRegions; i++) pt += people[i] as number;
  const pnt = 1 - pt;
  const m = clamp01(priorMean);
  const w = k / (k + (fin(shown) && shown > 0 ? shown : 0));
  const out: number[] = [];
  for (let i = 0; i < own.length; i++) {
    const p = people[i] as number;
    const p2 =
      i < topRegions
        ? pt > 0
          ? (p * (1 - m)) / pt
          : (1 - m) / topRegions
        : pnt > 0
          ? (p * m) / pnt
          : m / (own.length - topRegions);
    out.push(Math.max(0, (own[i] as number) + w * (p2 - p)));
  }
  const t = out.reduce((a, b) => a + b, 0);
  return t > 0 ? out.map((x) => x / t) : out;
}

/**
 * NLH MANIAC WIDTH, CONTINUOUS (inside opponentWagerFrequencyPricesTheCall only; replaces holdemManiacSampleGate's
 * floors): his PFR and 3-bet posterior means shrunk to people's rate by people's measured prior strength, no hand
 * floor, no credibility line; the widths are the read's existing maniac lines.
 */
/** NLH people's preflop rates by table size [rate, opportunities] (fit-pre, production exact counters pf.pfr / pf.3bet;
 *  heads-up 3-bet has 0 of 31: the short-handed rate stands in) and their measured prior strengths. */
export const OWF_PEOPLE_PREFLOP: Readonly<Record<string, readonly [number, number]>> =
  Object.freeze({
    'pfr.hu': [0.2, 60],
    'pfr.short': [0.1061, 3185],
    'pfr.full': [0.1017, 2931],
    '3bet.hu': [0.0524, 1965],
    '3bet.short': [0.0524, 1965],
    '3bet.full': [0.0383, 1539],
  });
export const OWF_PRIOR_HANDS_PFR = 24.2;
export const OWF_PRIOR_OPPS_3BET = 28.5;
export function owfShrunkRate(hits: number, opps: number, p0: number, k: number): number {
  const n = fin(opps) && opps > 0 ? opps : 0;
  const h = fin(hits) ? Math.max(0, Math.min(n, hits)) : 0;
  return (h + k * p0) / (n + k);
}
/** CALL-DOWN WEIGHT, CONTINUOUS (replaces holdemCallDownNeedsStyleEvidence's withhold inside the option): n / (n + K). */
export function owfEvidenceWeight(n: number, k: number = OWF_PRIOR_OPPS_FIRST): number {
  const x = fin(n) && n > 0 ? n : 0;
  return x / (x + k);
}
