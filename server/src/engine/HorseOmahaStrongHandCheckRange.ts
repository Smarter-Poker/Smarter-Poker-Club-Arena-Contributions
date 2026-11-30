/**
 * OMAHA STRONG-HAND CHECK IS PRICED, v2: TURN RANGE PROTECTION PRICED ON PEOPLE (lane l11-river, PLO-OWNER lead-11,
 * 2026-11-29; option omahaStrongHandCheckIsPriced, default OFF, read `=== true`, scopable per game with
 * horse.omahaGameScope). The v1 comparison (HorseOmahaStrongHandCheck.omahaStrongHandCheck, Nov 20, never graded,
 * never switched on) priced the hand alone with no river and on Horse-pooled inputs; the option's rule now calls this
 * module instead. The v1 pure functions stay exported for the modules that read their measured constants.
 *
 * THE MEASUREMENT (l11-river BUILD.md sections 2 and 5). Heads-up in a single-raised pot the Horse bets almost every
 * strong hand on the turn (PLO5 out of position 17 of 19 shown, in position 8 of 8; PLO4 6 of 6, 2 of 2), so the
 * range that checks the turn and meets a river bet is weak (PLO5 shown at the river: strong 2 of 33 by the turn) and
 * a pure river bluff wins there (PLO5 big+mid +21.2 +/- 3.1 bb per bet on the older builds).
 *
 * WHAT IT DOES. PLO4/PLO5 cash, THE TURN, heads-up, single-raised preflop pot (exactly one preflop raise), the Horse
 * with nothing to call (out of position first to act, or in position checked to), when the node's final answer is a
 * bet the card-impact model counts as a value bet: the bet is priced beside the check, INCLUDING THE RIVER of each
 * branch, on PEOPLE's measured play (PLO4/PLO5 cash Oct 27 - Nov 29 2026, a person against a Horse, heads-up,
 * single-raised; l11-river out/fit1.json sha256 below):
 *
 *   EV(bet)   = fold x pot + call x (e x (pot + 2B) - B) - raise x B   (the card-impact bet option on people's answer
 *               curve to a Horse turn bet)  + call x R(pot + 2B, after a called turn bet)
 *   EV(check) = the card-impact check (in position: pot x showdown share; out of position: his stab at people's turn
 *               stab frequency and people's shown non-value share of stabs, both moved by his own record)  + (1 - stab) x R(pot, after a checked-through turn)
 *   R(X)      = the river of the branch: he bets first with frequency s (people's, moved by his own record), size z,
 *               non-value share q; the Horse calls: s x zX x (2w - 1), w = q + (1 - q) e. Or the Horse bets its own
 *               turn pot share zh: (1 - fold_river(zh)) x zh X x (2e - 1) with people's river answer.
 *               In position he acts first: R = call term + (1 - s) x bet term. Out of position the Horse chooses the
 *               larger of the two (lead, or check and call).
 *   e         = the Horse's equity against the hands that continue (the card-impact figure, the lower of the model and
 *               its production calibration).
 *
 * HIS OWN FOLD RECORD (v2c). People's answer to a Horse turn bet and to a Horse river bet are moved by his own lifetime
 * public fold record to a street's first wager (small / big cells), as an odds ratio against people's fold at his own
 * size mix, shrunk by n / (n + k) with people's measured k (turn 10.4, river 11.7; l11-river out/fit3.json): a
 * player who never folds makes every value bet worth more, so a calling station is bet into.
 *
 * WHERE PROTECTION ENTERS. Against a bettor priced as people, one strong hand in the checking range moves no chip of
 * the other checked hands (his strategy is the population's): the only chips are this hand's own (the river bets it
 * meets). Against a bettor whose OWN public record bets the river more often than people, his extra bets are non-value
 * (he cannot bet more value than the cards give anyone): q(f) = 1 - s_people (1 - q_people) / f for f above the
 * people rate (q_people (f / s_people) below it), so the check meets more bluffs and wins more. That is the record ->
 * people -> equilibrium order: the bluff share of people's shown river bets is shrunk toward the equilibrium share
 * z / (1 + 2z) with the people-responder shrink of the harness (k = 20).
 *
 * THE DECISION (v2d). The check is taken only when EV(check) > EV(bet) (no fixed percentage, no clamp, no random
 * stream; the same decision always gives the same answer). Phi((EV(check) - EV(bet)) / error), the probability the
 * check is the better action given the comparison's own error, is reported in the verdict. (v2b/v2c took the check
 * with that probability; a mix by the comparison's uncertainty gives up EV wherever the error is large, measured as a
 * value loss against a calling station: l11-river BUILD.md section 8.)
 *
 * One formula for every opponent, public information only, nothing keyed to an account, a person or a Horse; no hand
 * class, position rule or size rule decides. It changes only a bet into a check: it never folds, never raises (a
 * non-nut hand never raises the turn or the river by this rule), never acts facing a wager, multiway, on the flop or
 * the river, in limped or re-raised pots, PLO6, PLO8, hold'em, tournaments, bomb pots or multi-board hands.
 * LIMITS: raises on the river are not priced in either branch; his river value bets are priced at the Horse's turn
 * equity against his continuing range; the own record is his lifetime river first-wager rate on every line.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  omahaCardImpact,
  omahaCardImpactLine,
  omahaCardImpactScope,
  type OmahaCardImpactRead,
  type OmahaCardImpactResponseCurve,
} from './HorseOmahaCardImpact.js';
import { omahaNoCategoricalRulesInScope } from './HorseOmahaNoCategoricalRules.js';
import { omahaCheckedToContinueCalibrated } from './HorseOmahaCheckedToBet.js';
import { preflopRaiseCount } from './HorseOmahaReraisedPot.js';
import type { OmahaStabDefenceRecord } from './HorseOmahaStabDefence.js';
import type { OmahaStrongHandCheckRecords } from './HorseOmahaStrongHandCheck.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round2 = (n: number) => Math.round(n * 100) / 100;
const MODEL_ROUNDING = 0.005;

/** l11-river out/fit1b.json (T1-T5) and out/fit2.json (T6): people's own actions, see the header. */
export const OMAHA_STRONG_HAND_CHECK_PEOPLE_SHA256 =
  '8464c6d467b96822aaa8fea7428bf6ae5175fb2fda6e5f037c96b4939fb94263';
export const OMAHA_STRONG_HAND_CHECK_PEOPLE_RECORD_SHA256 =
  'b6c7a906c4bce9df79818ac7540b9d8e4c31618f3f5c156a7c93c3aa5838071a';
/** l11-river out/fit3.json (T7): people's first answer to a street's first wager, heads-up, every pot and bettor */
export const OMAHA_STRONG_HAND_CHECK_PEOPLE_FOLD_SHA256 =
  '29e9db32218d5e206064becd0cd58dc7dff1f225253561dff13f97c755e84eb0';
/**
 * T7: people's fold share in the lifetime fold record's own definition (first answer to a street's first wager,
 * heads-up when made; small = at most 0.7 pot, big = above), and the record's prior answers k (method of moments on
 * people with >= 5 answers: turn 10.4 of 37 people, river 11.7 of 32).
 */
export const OMAHA_STRONG_HAND_CHECK_PEOPLE_FOLD: Readonly<
  Record<string, { small: number; big: number; all: number }>
> = Object.freeze({
  'plo4|turn': { small: 252 / 1009, big: 311 / 655, all: 563 / 1664 },
  'plo4|river': { small: 185 / 391, big: 290 / 435, all: 475 / 826 },
  'plo5|turn': { small: 410 / 1537, big: 665 / 1289, all: 1075 / 2826 },
  'plo5|river': { small: 412 / 743, big: 583 / 773, all: 995 / 1516 },
});
export const OMAHA_STRONG_HAND_CHECK_PEOPLE_FOLD_PRIOR: Readonly<Record<'turn' | 'river', number>> =
  Object.freeze({ turn: 10.4, river: 11.7 });

export interface OmahaStrongHandCheckPeopleCell {
  /** T1: a person's answer to the Horse's first turn wager, by size band (mean pot share of the band) */
  turnAnswer: readonly { share: number; fold: number; raise: number; n: number }[];
  /** T2: a person's turn stab after the Horse checks out of position: frequency, opportunities, mean size; shown stabs, air */
  turnStab: { rate: number; n: number; size: number; shown: number; air: number };
  /** T3: a person's first river wager after a checked-through turn (his chance): frequency, n, size; shown bets, air */
  riverChecked: { rate: number; n: number; size: number; shown: number; air: number };
  /** T5: the same after he called a Horse turn bet */
  riverCalled: { rate: number; n: number; size: number; shown: number; air: number };
  /** T4: a person's fold to the Horse's first river wager, by size band */
  riverAnswer: readonly { share: number; fold: number; n: number }[];
  /** T6: his river first-wager rate on unopened action, heads-up, every line (the lifetime record's definition) */
  riverUnopened: { rate: number; n: number };
}
export const OMAHA_STRONG_HAND_CHECK_PEOPLE: Readonly<
  Record<'plo4' | 'plo5', OmahaStrongHandCheckPeopleCell>
> = Object.freeze({
  plo4: {
    turnAnswer: [
      { share: 0.3, fold: 0.2568, raise: 0.098, n: 296 },
      { share: 0.51, fold: 0.241, raise: 0.0846, n: 390 },
      { share: 0.9, fold: 0.486, raise: 0.0605, n: 463 },
    ],
    turnStab: { rate: 0.4594, n: 468, size: 0.66, shown: 54, air: 8 },
    riverChecked: { rate: 0.3295, n: 352, size: 0.67, shown: 26, air: 5 },
    riverCalled: { rate: 0.2273, n: 506, size: 0.69, shown: 48, air: 9 },
    riverAnswer: [
      { share: 0.3, fold: 0.3871, n: 93 },
      { share: 0.54, fold: 0.5143, n: 140 },
      { share: 0.92, fold: 0.7004, n: 247 },
    ],
    riverUnopened: { rate: 0.3241, n: 1725 },
  },
  plo5: {
    turnAnswer: [
      { share: 0.29, fold: 0.2199, raise: 0.176, n: 341 },
      { share: 0.52, fold: 0.2774, raise: 0.0884, n: 328 },
      { share: 0.92, fold: 0.469, raise: 0.0474, n: 612 },
    ],
    turnStab: { rate: 0.4893, n: 703, size: 0.8, shown: 52, air: 6 },
    riverChecked: { rate: 0.2926, n: 540, size: 0.76, shown: 33, air: 2 },
    riverCalled: { rate: 0.2947, n: 492, size: 0.78, shown: 37, air: 5 },
    riverAnswer: [
      { share: 0.25, fold: 0.4308, n: 130 },
      { share: 0.55, fold: 0.661, n: 177 },
      { share: 0.93, fold: 0.7167, n: 300 },
    ],
    riverUnopened: { rate: 0.3565, n: 3153 },
  },
});
/** the shrink of people's shown bluff share toward the equilibrium share (the people responder's k, HorseGradeHarness) */
export const OMAHA_STRONG_HAND_CHECK_BLUFF_SHRINK = 20;
/** the own record's prior opportunities: method of moments on people's T3 rates (13 people with >= 10 chances) */
export const OMAHA_STRONG_HAND_CHECK_RECORD_PRIOR_OPPS = 14.2;

/** linear between the points, flat beyond the ends (the card-impact curve's rule) */
function at<T extends { share: number }>(pts: readonly T[], share: number, key: keyof T): number {
  const v = (p: T) => p[key] as unknown as number;
  if (share <= pts[0].share) return v(pts[0]);
  const last = pts[pts.length - 1];
  if (share >= last.share) return v(last);
  for (let i = 1; i < pts.length; i++)
    if (share <= pts[i].share) {
      const a = pts[i - 1];
      const b = pts[i];
      const t = (share - a.share) / (b.share - a.share);
      return v(a) + t * (v(b) - v(a));
    }
  return v(last);
}
function nearestN<T extends { share: number; n: number }>(
  pts: readonly T[],
  share: number
): number {
  let best = pts[0];
  for (const p of pts) if (Math.abs(p.share - share) < Math.abs(best.share - share)) best = p;
  return best.n;
}

/** The standard normal CDF (Abramowitz-Stegun 7.1.26 on erf). */
export function omahaStrongHandCheckPhi(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** People's non-value share of a first wager (shown air), shrunk toward the equilibrium share z / (1 + 2z). */
export function omahaStrongHandCheckPeopleBluffShare(c: {
  size: number;
  shown: number;
  air: number;
}): number {
  const eq = c.size / (1 + 2 * c.size);
  const k = OMAHA_STRONG_HAND_CHECK_BLUFF_SHRINK;
  return (c.air + k * eq) / (c.shown + k);
}

/**
 * His betting rate against people's, from his own lifetime record of first wagers on unopened action of a street
 * (n / (n + k) toward people's rate in the record's own definition), as an odds ratio; 1 with no record.
 */
export function omahaStrongHandCheckRecordRatio(
  /** people's rate in the record's own definition */
  pop: number,
  record: OmahaStabDefenceRecord | null | undefined
): { ratio: number; weight: number; n: number } {
  if (!(pop > 0) || !(pop < 1)) return { ratio: 1, weight: 0, n: 0 };
  if (!record || !fin(record.bets) || !fin(record.opps) || !(record.opps > 0) || record.bets < 0)
    return { ratio: 1, weight: 0, n: 0 };
  const k = OMAHA_STRONG_HAND_CHECK_RECORD_PRIOR_OPPS;
  const bets = record.bets <= record.opps ? record.bets : record.opps;
  const his = (bets + k * pop) / (record.opps + k);
  return {
    ratio: his / (1 - his) / (pop / (1 - pop)),
    weight: record.opps / (record.opps + k),
    n: record.opps,
  };
}
/** People's rate p of a line moved by his odds ratio: p x OR / (1 - p + p x OR), always a rate. */
export function omahaStrongHandCheckRateOf(p: number, ratio: number): number {
  return (p * ratio) / (1 - p + p * ratio);
}

/**
 * His fold against people's, from his own lifetime public fold record to a street's first wager (small and big
 * cells): his shrunk fold rate (F + k g) / (n + k) against people's at his own size mix (E + k g) / (n + k), E = the
 * folds people make at his counts; as an odds ratio; 1 with no record.
 */
export function omahaStrongHandCheckFoldRatio(
  variant: 'plo4' | 'plo5',
  street: 'turn' | 'river',
  records: OmahaStrongHandCheckRecords | null | undefined
): { ratio: number; weight: number; n: number } {
  const none = { ratio: 1, weight: 0, n: 0 };
  const g = OMAHA_STRONG_HAND_CHECK_PEOPLE_FOLD[`${variant}|${street}`];
  const k = OMAHA_STRONG_HAND_CHECK_PEOPLE_FOLD_PRIOR[street];
  if (!g) return none;
  const take = (c: { folds: number; opps: number } | null | undefined, rate: number) =>
    c && fin(c.opps) && fin(c.folds) && c.opps > 0 && c.folds >= 0
      ? { F: c.folds <= c.opps ? c.folds : c.opps, n: c.opps, E: c.opps * rate }
      : null;
  const a = take(records?.foldSmall, g.small);
  const b = take(records?.foldBig, g.big);
  const n = (a?.n ?? 0) + (b?.n ?? 0);
  if (!(n > 0)) return none;
  const his = ((a?.F ?? 0) + (b?.F ?? 0) + k * g.all) / (n + k);
  const ppl = ((a?.E ?? 0) + (b?.E ?? 0) + k * g.all) / (n + k);
  if (!(his > 0) || !(his < 1) || !(ppl > 0) || !(ppl < 1)) return none;
  return { ratio: his / (1 - his) / (ppl / (1 - ppl)), weight: n / (n + k), n };
}

/**
 * The non-value share of a bettor who bets with frequency f where people bet sPop with non-value share q0: above
 * people's rate every extra bet is non-value (value density fixed by the cards), below it his bets are value in
 * proportion.
 */
export function omahaStrongHandCheckBluffShareAt(f: number, sPop: number, q0: number): number {
  if (!(f > 0)) return 0;
  if (f >= sPop) return 1 - (sPop * (1 - q0)) / f;
  return (q0 * f) / sPop;
}

export interface OmahaStrongHandCheckRiver {
  /** chips the river adds over a check-down of pot X */
  value: number;
  /** its variance from the measured frequencies */
  variance: number;
}
/**
 * The river of one branch at pot X: he bets first with frequency s (size z of the pot, non-value share q) and the
 * Horse calls; or the Horse bets its own pot share zh and he calls with people's measured answer.
 */
export function omahaStrongHandCheckRiverValue(i: {
  X: number;
  stack: number;
  inPosition: boolean;
  s: number;
  sN: number;
  z: number;
  q: number;
  e: number;
  eVar: number;
  zh: number;
  answer: readonly { share: number; fold: number; n: number }[];
}): OmahaStrongHandCheckRiver {
  if (!(i.X > 0) || !(i.stack > 0)) return { value: 0, variance: 0 };
  const his = Math.min(i.z * i.X, i.stack);
  const mine = Math.min(i.zh * i.X, i.stack);
  const w = i.q + (1 - i.q) * i.e;
  const callTerm = i.s * his * (2 * w - 1);
  const foldR = at(i.answer, mine / i.X, 'fold');
  const nR = nearestN(i.answer, mine / i.X);
  const betTerm = (1 - foldR) * mine * (2 * i.e - 1);
  const sVar = (i.s * (1 - i.s)) / Math.max(1, i.sN);
  const fVar = (foldR * (1 - foldR)) / Math.max(1, nR);
  if (i.inPosition) {
    const value = callTerm + (1 - i.s) * betTerm;
    const dS = his * (2 * w - 1) - betTerm;
    const dE = i.s * his * 2 * (1 - i.q) + (1 - i.s) * (1 - foldR) * mine * 2;
    const dF = (1 - i.s) * mine * (2 * i.e - 1);
    return { value, variance: dS * dS * sVar + dE * dE * i.eVar + dF * dF * fVar };
  }
  if (callTerm >= betTerm) {
    const dS = his * (2 * w - 1);
    const dE = i.s * his * 2 * (1 - i.q);
    return { value: callTerm, variance: dS * dS * sVar + dE * dE * i.eVar };
  }
  const dE = (1 - foldR) * mine * 2;
  const dF = mine * (2 * i.e - 1);
  return { value: betTerm, variance: dE * dE * i.eVar + dF * dF * fVar };
}

/** A unit draw from public decision state and the Horse's own cards (FNV-1a); no random stream is read. */
export function omahaStrongHandCheckRangeDraw(hero: SeatPlayer, gs: HorseGameStateV2): number {
  const card = (c: Card) => `${c.rank}${String(c.suit)[0]}`;
  const text = [
    (hero.cards ?? []).map(card).join(''),
    (gs.communityCards ?? []).map(card).join(''),
    hero.seat,
    'range',
    Math.round((gs.pot ?? 0) * 100),
  ].join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}

export interface OmahaStrongHandCheckRangeSpot {
  variant: 'plo4' | 'plo5';
  opponent: SeatPlayer;
  inPosition: boolean;
}
/** The spot: PLO4/PLO5 cash turn, heads-up, single-raised preflop, nothing to call. Public information only. */
export function omahaStrongHandCheckRangeSpot(
  hero: SeatPlayer,
  gs: HorseGameStateV2
): OmahaStrongHandCheckRangeSpot | null {
  try {
    if (!omahaNoCategoricalRulesInScope(hero, gs)) return null;
    if (String(gs.stage ?? '') !== 'turn') return null;
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    if (variant !== 'plo4' && variant !== 'plo5') return null;
    if (fin(gs.toCall) && gs.toCall > 0) return null;
    if (preflopRaiseCount(gs.actionHistory as never) !== 1) return null;
    const scope = omahaCardImpactScope(hero, gs);
    if (!scope || scope.street !== 'turn') return null;
    const history = Array.isArray(gs.actionHistory) ? gs.actionHistory : [];
    // nothing wagered on this turn yet: out of position first to act, or in position after his check
    const turnActs = history.filter((a) => String(a.stage) === 'turn');
    if (turnActs.some((a) => a.action !== 'check')) return null;
    const hisCheck = turnActs.some((a) => a.seat === scope.opponent.seat);
    if (hisCheck !== scope.heroCloses) return null;
    return { variant, opponent: scope.opponent, inPosition: scope.heroCloses };
  } catch {
    return null;
  }
}

export interface OmahaStrongHandCheckRangeVerdict {
  action: 'check' | 'bet';
  evCheck: number;
  evBet: number;
  error: number;
  /** Phi((EV(check) - EV(bet)) / error): the probability the check is the better action (reported) */
  pCheck: number;
  draw: number;
  value: boolean;
  inPosition: boolean;
  /** his river odds ratio to people's (1 = no record) and its weight n / (n + k) */
  ratio: number;
  weight: number;
  /** his turn and river fold odds ratios to people's (1 = no record) */
  foldTurnRatio: number;
  foldRiverRatio: number;
  riverCheck: number;
  riverBet: number;
  /** his call share of the bet, and the share of checks that reach the river unbet (1 - his turn stab) */
  call: number;
  pass: number;
}

/** The comparison for the bet `amount`; null when a number cannot be computed. */
export function omahaStrongHandCheckRange(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  spot: OmahaStrongHandCheckRangeSpot,
  amount: number,
  rake: number,
  riverRecord: OmahaStabDefenceRecord | null | undefined,
  turnRecord: OmahaStabDefenceRecord | null | undefined,
  /** tests only */
  drawOverride?: number,
  /** his lifetime public fold records to a turn's and a river's first wager; absent = people */
  foldRecords?: {
    turn?: OmahaStrongHandCheckRecords | null;
    river?: OmahaStrongHandCheckRecords | null;
  } | null
): OmahaStrongHandCheckRangeVerdict | null {
  const pot = gs.pot;
  if (!fin(pot) || !(pot > 0) || !fin(amount) || !(amount > 0)) return null;
  const r = fin(rake) && rake >= 0 && rake < 1 ? rake : 0;
  const opp = spot.opponent;
  const people = OMAHA_STRONG_HAND_CHECK_PEOPLE[spot.variant];
  const own = omahaStrongHandCheckRecordRatio(people.riverUnopened.rate, riverRecord);
  // his turn stab after the Horse's check (out of position only): people's rate moved by his own turn record (his
  // turn first wagers on unopened action; people's rate in that spot is the turn stab after a Horse check)
  const stabOwn = omahaStrongHandCheckRecordRatio(people.turnStab.rate, turnRecord);
  const sT = spot.inPosition ? 0 : omahaStrongHandCheckRateOf(people.turnStab.rate, stabOwn.ratio);
  const qT = omahaStrongHandCheckBluffShareAt(
    sT,
    people.turnStab.rate,
    omahaStrongHandCheckPeopleBluffShare(people.turnStab)
  );
  // people's answer to a Horse turn bet moved by his own turn fold record (odds ratio); the raise share of his
  // continues is kept
  const foldT = omahaStrongHandCheckFoldRatio(spot.variant, 'turn', foldRecords?.turn);
  const foldR = omahaStrongHandCheckFoldRatio(spot.variant, 'river', foldRecords?.river);
  const responseAt: OmahaCardImpactResponseCurve = people.turnAnswer.map((p) => {
    const f = omahaStrongHandCheckRateOf(p.fold, foldT.ratio);
    const cont = 1 - f;
    // a player who folds less than people continues more by calling (people's raise share stays); one who folds
    // more keeps people's raise share of his (fewer) continues. The raise share of his continues then moves with his
    // own turn aggression record (his unopened turn bet rate against people's, the same odds ratio as his stab): a
    // player who never bets is not priced to raise like people (no raise record exists in the providers)
    const r0 = f <= p.fold ? p.raise : (p.raise * cont) / (1 - p.fold);
    const q = cont > 0 ? r0 / cont : 0;
    return { share: p.share, cont, raise: cont * omahaStrongHandCheckRateOf(q, stabOwn.ratio) };
  });
  const riverAnswer = people.riverAnswer.map((p) => ({
    share: p.share,
    fold: omahaStrongHandCheckRateOf(p.fold, foldR.ratio),
    n: p.n + foldR.n,
  }));
  const a = round2(Math.min(amount, hero.stack));
  const read: OmahaCardImpactRead = {
    measured: false,
    continueRate: null,
    riverCallRate: null,
    betCheckedTo: sT,
    bluffShare: qT,
  };
  const impact = omahaCardImpact({
    hole: hero.cards,
    board: gs.communityCards ?? [],
    dead: hero.knownDeadCards ?? [],
    pot,
    heroStack: hero.stack,
    oppStack: opp.stack,
    heroCloses: spot.inPosition,
    line: omahaCardImpactLine(hero, opp, gs),
    read,
    amounts: [a],
    seedSalt: opp.seat * 16 + hero.seat,
    responseAt,
    stabSize: people.turnStab.size,
  });
  if (!impact) return null;
  const check = impact.options.find((o) => o.action === 'check');
  const bet = impact.options.find((o) => o.action !== 'check');
  if (!check || !bet || !fin(check.ev) || !fin(bet.ev)) return null;
  const eff = Math.max(1, impact.opp.effective);
  const sd = impact.showdown;
  const B = Math.min(a, opp.stack);
  const fold = bet.fold;
  const call = bet.call;
  const raise = bet.raise;
  const raw = bet.continueEquity;
  const cal = omahaCheckedToContinueCalibrated(raw, Math.max(1, eff * (call + raise)));
  const e = raw < cal.share ? raw : cal.share;
  const eVar = (raw * (1 - raw)) / Math.max(1, eff * Math.max(call + raise, 0.01)) + cal.variance;
  const stack = Math.min(hero.stack, opp.stack);
  const zh = a / pot;
  // the river after a checked-through turn: his rate moved by his own record, his bluff share by the frequency
  const q0x = omahaStrongHandCheckPeopleBluffShare(people.riverChecked);
  const sx = omahaStrongHandCheckRateOf(people.riverChecked.rate, own.ratio);
  const qx = omahaStrongHandCheckBluffShareAt(sx, people.riverChecked.rate, q0x);
  const rx = omahaStrongHandCheckRiverValue({
    X: pot,
    stack,
    inPosition: spot.inPosition,
    s: sx,
    sN: people.riverChecked.n + own.n,
    z: people.riverChecked.size,
    q: qx,
    e,
    eVar,
    zh,
    answer: riverAnswer,
  });
  // the river after a called turn bet
  const q0b = omahaStrongHandCheckPeopleBluffShare(people.riverCalled);
  const sb = omahaStrongHandCheckRateOf(people.riverCalled.rate, own.ratio);
  const qb = omahaStrongHandCheckBluffShareAt(sb, people.riverCalled.rate, q0b);
  const rb = omahaStrongHandCheckRiverValue({
    X: pot + 2 * B,
    stack: stack - B,
    inPosition: spot.inPosition,
    s: sb,
    sN: people.riverCalled.n + own.n,
    z: people.riverCalled.size,
    q: qb,
    e,
    eVar,
    zh,
    answer: riverAnswer,
  });
  const pass = 1 - sT;
  // v2d: the check is priced on the same equity basis as the bet: the model's showdown share is held to its production
  // calibration exactly as the bet's continuing equity is (the lower of the two), and the check's pot share scales with it
  const sdCal = omahaCheckedToContinueCalibrated(sd, eff);
  const sdUse = sd < sdCal.share ? sd : sdCal.share;
  const checkEv = sd > 0 ? (check.ev * sdUse) / sd : check.ev;
  const evCheck = (checkEv + pass * rx.value) * (1 - r);
  const evBet =
    fold * pot * (1 - r) +
    call * (e * (pot + 2 * B) * (1 - r) - a) -
    raise * a +
    call * rb.value * (1 - r);
  // error: the people answer's binomial error on the chips that ride on it, the equity's sample error, the showdown
  // share on the model's effective range, the two rivers, the model's rounding
  const nT = nearestN(people.turnAnswer, a / pot) + foldT.n;
  const fse = Math.sqrt((fold * (1 - fold)) / Math.max(1, nT));
  const ride = Math.abs(pot * (1 - r) - (e * (pot + 2 * B) * (1 - r) - a));
  const sTvar = spot.inPosition ? 0 : (sT * (1 - sT)) / Math.max(1, people.turnStab.n);
  const variance =
    (fse * ride) ** 2 +
    (call * (pot + 2 * B) * (1 - r)) ** 2 * eVar +
    pot * pot * ((sd * (1 - sd)) / eff + MODEL_ROUNDING ** 2) +
    sTvar * rx.value * rx.value +
    (pass * pass * rx.variance + call * call * rb.variance) * (1 - r) * (1 - r) +
    3 * (MODEL_ROUNDING * (pot + 2 * B)) ** 2;
  const error = Math.sqrt(variance);
  if (!fin(error) || !(error > 0)) return null;
  // v2d: the check is taken only when its expected value beats the bet's (the brief's rule); pCheck is reported (the
  // probability the check is the better of the two given the error), and the draw only by tests
  const pCheck = omahaStrongHandCheckPhi((evCheck - evBet) / error);
  const better = fin(drawOverride) ? drawOverride < pCheck : evCheck > evBet;
  const draw = fin(drawOverride) ? drawOverride : omahaStrongHandCheckRangeDraw(hero, gs);
  return {
    action: bet.value === true && better ? 'check' : 'bet',
    evCheck: round2(evCheck),
    evBet: round2(evBet),
    error: round2(error),
    pCheck,
    draw,
    value: bet.value === true,
    inPosition: spot.inPosition,
    ratio: own.ratio,
    weight: own.weight,
    foldTurnRatio: foldT.ratio,
    foldRiverRatio: foldR.ratio,
    riverCheck: round2(rx.value),
    riverBet: round2(rb.value),
    call,
    pass,
  };
}

export interface OmahaStrongHandCheckRangeResult {
  decision: HorseDecision;
  priced: boolean;
  changed: boolean;
  verdict?: OmahaStrongHandCheckRangeVerdict;
}
/**
 * The option's one entry. `on` is the option (read `=== true` by the caller); `recordOf` returns the opponent's
 * lifetime public first-wager record of a street or null (people). Every decision that is not a bet in the spot is
 * returned as given (the same object).
 */
export function omahaStrongHandCheckRangeRule(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  on: boolean,
  rake: number,
  recordOf: (opponent: SeatPlayer, street: 'turn' | 'river') => OmahaStabDefenceRecord | null,
  /** his lifetime public fold records to a street's first wager; absent = people */
  recordsOf?: (opponent: SeatPlayer, street: 'turn' | 'river') => OmahaStrongHandCheckRecords | null
): OmahaStrongHandCheckRangeResult {
  const same: OmahaStrongHandCheckRangeResult = { decision, priced: false, changed: false };
  if (!on || (decision.action !== 'bet' && decision.action !== 'all_in')) return same;
  try {
    const spot = omahaStrongHandCheckRangeSpot(hero, gs);
    if (!spot) return same;
    const amount = fin(decision.amount) ? (decision.amount as number) : hero.stack;
    const read = (street: 'turn' | 'river') => {
      try {
        return recordOf(spot.opponent, street);
      } catch {
        return null;
      }
    };
    const folds = (street: 'turn' | 'river') => {
      try {
        return recordsOf ? recordsOf(spot.opponent, street) : null;
      } catch {
        return null;
      }
    };
    const verdict = omahaStrongHandCheckRange(
      hero,
      gs,
      spot,
      amount,
      rake,
      read('river'),
      read('turn'),
      undefined,
      { turn: folds('turn'), river: folds('river') }
    );
    if (!verdict) return same;
    if (verdict.action !== 'check') return { decision, priced: true, changed: false, verdict };
    const checked: HorseDecision = { ...decision, action: 'check' };
    delete checked.amount;
    return { decision: checked, priced: true, changed: true, verdict };
  } catch {
    return same;
  }
}
