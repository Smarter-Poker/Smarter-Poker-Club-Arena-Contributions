/**
 * omahaFlopTurnBluffIsLinePriced (PLO-OWNER lead-11 lane bluff 2026-11-29, default OFF, read `=== true`).
 *
 * THE V38 EV ENGINE'S FOLD MODEL, PEOPLE-MEASURED, HEADS-UP FLOP AND TURN. The V38 engine prices a Horse's first
 * flop or turn wager s into the pot P he sees with mdfFold: s / (P + s) x foldMul, foldMul = OMAHA_EV_FOLD_MODEL
 * foldOverMdf (PLO4 1.289, PLO5 1.458: every seat of every pot pooled, mostly multiway, mostly Horses) x his read, then
 * the V53, V86 and style multipliers. Heads-up, people fold at about the equilibrium s / (P + s) (fit below: m 0.8 to
 * 1.2), so the engine credits his fold 30 to 50% too high and over-bluffs: live heads-up PLO5 flop c-bets lose
 * -9.20 +/- 2.67 bb a bet against people (n 237 answers), and V38's own recorded heads-up flop bets against people
 * fold 15% against a 24% break-even (n 160) (plo-lead7-01TLQer8/l11-bluff/BUILD.md).
 *
 * With the option on, PLO4/PLO5 cash in the priced scope (omahaPricedInScope), the flop or the turn, heads-up, nothing
 * to call, his fold share to a bet s into P is
 *     f = m x s / (P + s)      (a probability: never above 1)
 * with m in the evidence order, the same function for every opponent:
 *  1. EQUILIBRIUM ANCHOR m = 1.
 *  2. PEOPLE (HorseOmahaV38PeopleFoldTables.json, scripts/ops/omaha-v38-people-fold-fit.mjs: answers by PEOPLE only to
 *     the first wager of a heads-up flop or turn): the size cell (game | street | size) shrunk to the anchor, the
 *     pot-type cell (limped / single-raised / re-raised) to the size cell, and the bettor's line cell (agg / vsAgg /
 *     chk) to the pot cell, each by k pseudo-answers at the cell's own equilibrium fold:
 *         m_cell = (F + k g m_parent) / (E + k g)      F folds, E the equilibrium folds of the bets answered, g = E / n
 *     k = OMAHA_STRONG_HAND_CHECK_FOLD_PRIOR_OPPS.turn (27.8 answers, the measured between-player prior of a turn
 *     answer; the flop uses the same, it has none of its own).
 *  3. HIS OWN RECORD moves people's m, by street, in the units of the record it reads:
 *     - a flop c-bet (the Horse made the last preflop raise): his fold-to-c-bet counts (HorseMind.foldToCbetCountsOf)
 *       over people's measured heads-up c-bet fold share of the game (this table's agg flop cells pooled):
 *       m = m_people x d / dPop, d = (folds + K dPop) / (opps + K);
 *     - the turn: his first-wager fold records small (<= 0.7 pot) and big (the same OPPONENT-HUD records the river
 *       opening price reads) against the equilibrium folds of those sizes in this table:
 *       m = (F + k g m_people) / (E + k g), E = sum opps x g_size;
 *     - otherwise (no such record): his all-street durable fold-to-bet counters (HorseMind.foldToBetCountersOf) over
 *       the person population of that counter, m = m_people x d / dPop (K 16, dPop PLO4 0.4235 / PLO5 0.4297,
 *       OMAHA_FLOP_BET_PERSON_FOLD_FIT).
 *     No record at all: m = m_people.
 * It replaces the whole multiplier chain for the bet (the card-removal delta still applies on top, inside V38). No
 * identity input, no size rule, no clamp: the size enters continuously through s / (P + s) and its cell. Pure.
 *
 * THE LINE PRICE (job C). A one-street price misses what a heads-up bluff earns later: called, the bettor barrels
 * again into a bigger pot, and people fold the turn and the river at their own measured rates (people's river answers
 * fold 67% to a heads-up PLO5 river barrel against a 39% break-even). So the called branch of each flop or turn bet
 * carries omahaLineContinuationValue: the value of his best zero-equity later barrel, chosen over the sizes 1/3, 1/2,
 * 3/4 and pot (stack-capped), at the folds of the same evidence order (his record -> people's turn table / river
 * table -> equilibrium), recursively (flop: turn then river; turn: river), never below 0 (he may always check).
 * V38 weights it by the share of his called branch he does not already win at showdown (1 - his equity), so a made
 * hand is not paid twice. A calling station's records give folds near 0 and the value 0.
 * CORRECTED (PLO-OWNER lead-12 lane line2, 2026-12-01): the check line carries its own later-street value on the same
 * footing (he checks it through, the Horse bets the next street), each line's next street is reached at people's
 * measured chance to check it through, and the river leg is credited only on the live river logic's measured share of
 * river bluffs. See THE LINE below.
 */
import tables from './HorseOmahaV38PeopleFoldTables.json' with { type: 'json' };
// omahaPeopleTablesArePerPlayer: the table comes through the one door (the per-player one inside the option's frame)
import { omahaPeopleFoldCells } from './HorseOmahaPeopleTables.js';
import { OMAHA_STRONG_HAND_CHECK_FOLD_PRIOR_OPPS } from './HorseOmahaStrongHandCheck.js';
import { OMAHA_FLOP_BET_PERSON_FOLD_FIT } from './HorseOmahaFlopBetMeasuredFoldShare.js';
import { omahaFoldMultiplierOnPeople, omahaPeopleFoldMultiplier } from './HorseOmahaPeopleFold.js';

interface PeopleCell {
  n: number;
  fold: number;
  raise: number;
  eq: number;
}
const T = tables as unknown as { version: string; cells: Record<string, PeopleCell> };
export const OMAHA_V38_PEOPLE_FOLD_VERSION: string = T.version;

export type OmahaV38FoldStreet = 'flop' | 'turn';
export type OmahaV38FoldLine = 'agg' | 'vsAgg' | 'chk';
export type OmahaV38PotType = 'L' | 'S' | 'R';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const SIZES = ['a<40', 'b40-70', 'c70-110', 'd>110'] as const;
export function omahaV38FoldSizeCell(ratio: number): (typeof SIZES)[number] {
  return ratio < 0.4 ? 'a<40' : ratio < 0.7 ? 'b40-70' : ratio <= 1.1 ? 'c70-110' : 'd>110';
}
export const OMAHA_V38_FOLD_PRIOR_ANSWERS = OMAHA_STRONG_HAND_CHECK_FOLD_PRIOR_OPPS.turn;

function shrink(cell: PeopleCell | undefined, k: number, parent: number): number {
  if (!cell || !(cell.n > 0) || !(cell.eq > 0)) return parent;
  const g = cell.eq / cell.n;
  const m = (Math.min(cell.fold, cell.n) + k * g * parent) / (cell.eq + k * g);
  return fin(m) && m >= 0 ? m : parent;
}

/** People's fold multiplier on s / (P + s) for this bet, and the people answers in its size cell (0: the anchor). */
export function omahaV38PeopleFoldMultiplier(
  variant: string,
  street: OmahaV38FoldStreet,
  line: OmahaV38FoldLine,
  pot: OmahaV38PotType,
  ratio: number
): { m: number; n: number } {
  const game = String(variant ?? '').toLowerCase();
  if ((game !== 'plo4' && game !== 'plo5') || !(ratio > 0)) return { m: 1, n: 0 };
  const k = OMAHA_V38_FOLD_PRIOR_ANSWERS;
  let i = SIZES.indexOf(omahaV38FoldSizeCell(ratio));
  // a size no answer reached reads the next smaller measured size
  while (i > 0 && !T.cells[`${game}|${street}|all|all|${SIZES[i]}`]) i--;
  const size = SIZES[i];
  const all = T.cells[`${game}|${street}|all|all|${size}`];
  if (!all) return { m: 1, n: 0 };
  const mSize = shrink(all, k, 1);
  const mPot = shrink(T.cells[`${game}|${street}|all|${pot}|${size}`], k, mSize);
  const m = shrink(T.cells[`${game}|${street}|${line}|${pot}|${size}`], k, mPot);
  return { m, n: all.n };
}

/** His own record moves people's multiplier: m x d / dPop (d his shrunk fold-to-bet read). */
export function omahaV38HisFoldMultiplier(
  variant: string,
  mPeople: number,
  counters: { hit: number; opp: number } | null
): number {
  const F = OMAHA_FLOP_BET_PERSON_FOLD_FIT;
  const game = String(variant ?? '').toLowerCase() === 'plo5' ? 'plo5' : 'plo4';
  const pop = F.personPopulation[game];
  const opp = counters && fin(counters.opp) && counters.opp > 0 ? counters.opp : 0;
  if (!(opp > 0)) return mPeople;
  const hit = Math.max(0, Math.min(opp, fin(counters!.hit) ? counters!.hit : 0));
  const d = (hit + F.priorStrength * pop) / (opp + F.priorStrength);
  const m = (mPeople * d) / pop;
  return fin(m) && m >= 0 ? m : mPeople;
}

const pooled = (
  game: string,
  street: OmahaV38FoldStreet,
  line: string,
  sizes: readonly string[]
) => {
  let n = 0;
  let fold = 0;
  let eq = 0;
  for (const p of ['L', 'S', 'R'])
    for (const z of sizes) {
      const c = T.cells[`${game}|${street}|${line}|${p}|${z}`];
      if (c) {
        n += c.n;
        fold += c.fold;
        eq += c.eq;
      }
    }
  return { n, fold, eq };
};
/** People's heads-up fold share to a flop c-bet (the agg flop cells of the game pooled). */
export function omahaV38PeopleCbetFold(variant: string): number | null {
  const game = String(variant ?? '').toLowerCase();
  const c = pooled(game, 'flop', 'agg', SIZES);
  return c.n > 0 ? c.fold / c.n : null;
}
/** The mean equilibrium fold of people's heads-up turn first wagers, small (<= 0.7 pot) and big. */
export function omahaV38TurnSizeEquilibrium(
  variant: string
): { small: number; big: number } | null {
  const game = String(variant ?? '').toLowerCase();
  const sm = pooled(game, 'turn', 'all', ['a<40', 'b40-70']);
  const bg = pooled(game, 'turn', 'all', ['c70-110', 'd>110']);
  return sm.n > 0 && bg.n > 0 ? { small: sm.eq / sm.n, big: bg.eq / bg.n } : null;
}

export interface OmahaV38FoldRecord {
  /** his all-street durable fold-to-bet counters */
  counters: { hit: number; opp: number } | null;
  /** his fold-to-c-bet counts (read on a flop c-bet) */
  cbet?: { folds: number; opps: number } | null;
  /** his turn first-wager fold records by size */
  turn?: {
    small: { folds: number; opps: number } | null;
    big: { folds: number; opps: number } | null;
  } | null;
}

/** His multiplier from the record that fits the street and line, shrunk to people's (see the header, step 3). */
export function omahaV38RecordMultiplier(
  variant: string,
  street: OmahaV38FoldStreet,
  line: OmahaV38FoldLine,
  mPeople: number,
  rec: OmahaV38FoldRecord
): number {
  const K = OMAHA_FLOP_BET_PERSON_FOLD_FIT.priorStrength;
  if (street === 'flop' && line === 'agg' && rec.cbet && fin(rec.cbet.opps) && rec.cbet.opps > 0) {
    const pop = omahaV38PeopleCbetFold(variant);
    if (pop !== null && pop > 0) {
      const opps = rec.cbet.opps;
      const folds = Math.max(0, Math.min(opps, fin(rec.cbet.folds) ? rec.cbet.folds : 0));
      const m = (mPeople * ((folds + K * pop) / (opps + K))) / pop;
      if (fin(m) && m >= 0) return m;
    }
  }
  if (street === 'turn' && rec.turn && (rec.turn.small || rec.turn.big)) {
    const g = omahaV38TurnSizeEquilibrium(variant);
    if (g) {
      const cells = [
        { c: rec.turn.small, eq: g.small },
        { c: rec.turn.big, eq: g.big },
      ];
      let F = 0;
      let E = 0;
      let n = 0;
      for (const { c, eq } of cells) {
        if (!c || !fin(c.folds) || !fin(c.opps) || !(c.opps > 0) || c.folds < 0) continue;
        F += Math.min(c.folds, c.opps);
        E += c.opps * eq;
        n += c.opps;
      }
      if (n > 0) {
        const k = OMAHA_V38_FOLD_PRIOR_ANSWERS;
        const gm = E / n;
        const m = (F + k * gm * mPeople) / (E + k * gm);
        if (fin(m) && m >= 0) return m;
      }
    }
  }
  return omahaV38HisFoldMultiplier(variant, mPeople, rec.counters);
}

/** The pot type from the number of preflop raises; the line from the public action of the street before. */
export function omahaV38PotTypeOf(preflopRaises: number): OmahaV38PotType {
  return preflopRaises <= 0 ? 'L' : preflopRaises === 1 ? 'S' : 'R';
}
export function omahaV38LineOf(
  history:
    | ReadonlyArray<{ seat: number; stage?: unknown; action?: unknown; isFullRaise?: unknown }>
    | undefined,
  street: OmahaV38FoldStreet,
  seat: number
): OmahaV38FoldLine {
  const prev = street === 'flop' ? 'preflop' : 'flop';
  let last: number | null = null;
  for (const a of Array.isArray(history) ? history : []) {
    const act = String(a.action);
    if (
      String(a.stage) === prev &&
      (act === 'bet' || act === 'raise' || (act === 'all_in' && a.isFullRaise !== false))
    )
      last = a.seat;
  }
  return last === null ? 'chk' : last === seat ? 'agg' : 'vsAgg';
}

/** His fold share to `wager` into `potFacing` (a probability), or null for a bet it cannot price. */
export function omahaV38PeopleFoldShare(
  variant: string,
  street: OmahaV38FoldStreet,
  line: OmahaV38FoldLine,
  pot: OmahaV38PotType,
  record: OmahaV38FoldRecord,
  potFacing: number,
  wager: number
): number | null {
  if (!fin(potFacing) || !fin(wager) || !(potFacing > 0) || !(wager > 0)) return null;
  const ratio = wager / potFacing;
  const ppl = omahaV38PeopleFoldMultiplier(variant, street, line, pot, ratio);
  const m = omahaV38RecordMultiplier(variant, street, line, ppl.m, record);
  return Math.min(1, (m * wager) / (potFacing + wager));
}

/**
 * THE LINE (omahaFlopTurnBluffIsLinePriced; job C 2026-11-29, corrected PLO-OWNER lead-12 lane line2 2026-12-01).
 * A heads-up flop or turn decision with nothing to call is priced as two LINES on the same footing, and the difference
 * decides (V38, HorseEvEngine.evaluateSpot):
 *     check:  realized(eq) x checkMul x P  +  (1 - eq)     x Qc x W_next(P, S, chk)
 *     bet s:  f P + (1 - f) [ realized(eqCont)(P + 2s) - s + (1 - eqCont) x Qb x W_next(P + 2s, S - s, agg) ]
 * W is the later-street zero-equity option value with the Horse able to bet first-in: the better of his own bet line
 * and his check line, never below 0 (he may always check and give up):
 *     river:  W_r(P, S, l) = rho_r(l) x max(0, max_b [ f_r(b) P - (1 - f_r(b)) b ])
 *     turn:   W_t(P, S, l) = max(0, max_b [ f_t(b) P - (1 - f_t(b)) b + (1 - f_t(b)) Qb_r W_r(P + 2b, S - b, agg) ],
 *                                   Qc_r W_r(P, S, chk))
 * b over 1/3, 1/2, 3/4 and pot of P (pot limit), never above S. f(b) = m x b / (P + b), m his record shrunk to PEOPLE's
 * measured heads-up answers on that street and line (turn: this table's agg / chk cells by pot type and size; river:
 * HorseOmahaPeopleFoldTables agg / chk by size), shrunk to equilibrium m = 1.
 * Q is the chance the line reaches the next street with the Horse first to bet, from PEOPLE's measured wager rate with
 * nothing to call heads-up (this table's lead cells): out of position a check reaches it when he checks back
 * (Qc = 1 - q(checkedTo, this street, his line)) and a called bet always does (Qb = 1); in position a check closes the
 * street and a called bet too, and the next street reaches the Horse when he checks to him there
 * (Qc = 1 - q(first, next, chk), Qb = 1 - q(first, next, vsAgg)).
 * rho_r is the share of river spots where the LIVE river logic actually bets a hand that is behind: the river leg is
 * credited only there (OMAHA_LINE_RIVER_REALIZATION, measured; the R+C column when the priced river bluff pair is on).
 * The turn leg is not discounted: with this option on the turn bet is decided by this same price.
 * Why (lead-12 lane line2 BUILD.md): the job C price credited later-street folds to the BET only and to a river barrel on
 * every runout; a check keeps a later-street line too (delayed bet / probe), and the live river logic bluffs 21-41% of
 * the hands that are behind there, so L moved checks into bets that the hand audit judged correct.
 * Pure; no identity input, no clamp, no size rule.
 */
const LINE_SIZES = [0.33, 0.5, 0.75, 1] as const;
type FoldRec = { folds: number; opps: number } | null;
export interface OmahaLineRecords {
  turn: { small: FoldRec; big: FoldRec } | null;
  river: { small: FoldRec; big: FoldRec } | null;
  counters: { hit: number; opp: number } | null;
}
export type OmahaLineKind = 'agg' | 'chk';
/**
 * The live river logic's bluff-class bet share heads-up, by game and line (agg = after his turn bet, chk = after a
 * checked turn: delayed and probe pooled), measured on the memory-on lawful replay of 1,001 real river decisions with a
 * person x 3 seeds (plo-lead7-01TLQer8/l11-bluff/out/cmp-RC-memC.md, node-seeds n in brackets): live = the river options
 * as served (R+C off); rc = with omahaRiverBluffRollIsPriced + omahaRiverBluffIsPricedOnPeopleFolds on.
 */
export const OMAHA_LINE_RIVER_REALIZATION = {
  live: {
    plo4: { agg: 0.276 /* 225 */, chk: 0.286 /* 168 */ },
    plo5: { agg: 0.41 /* 312 */, chk: 0.295 /* 312 */ },
  },
  rc: {
    plo4: { agg: 0.324, chk: 0.369 },
    plo5: { agg: 0.66, chk: 0.531 },
  },
} as const;
export interface OmahaLineContext {
  variant: string;
  pot: OmahaV38PotType;
  rec: OmahaLineRecords;
  /** the Horse acts last on this street heads-up */
  ip: boolean;
  /** omahaRiverBluffRollIsPriced and omahaRiverBluffIsPricedOnPeopleFolds both on: the river logic bets the rc share */
  riverPriced: boolean;
}
type LeadCell = { n: number; bet: number };
const LEAD = ((tables as unknown as { lead?: Record<string, LeadCell> }).lead ?? {}) as Record<
  string,
  LeadCell
>;
/** People's chance to wager with nothing to call heads-up (role first / checkedTo, his line, pot type), shrunk to the
 *  street and role cell by k pseudo-decisions; 0 where nothing is measured (he is assumed to check through). */
export function omahaV38PeopleLeadShare(
  variant: string,
  street: 'flop' | 'turn' | 'river',
  role: 'first' | 'checkedTo',
  line: OmahaV38FoldLine,
  pot: OmahaV38PotType
): number {
  const game = String(variant ?? '').toLowerCase();
  const root = LEAD[`${game}|${street}|${role}|all|all`];
  if (!root || !(root.n > 0)) return 0;
  const k = OMAHA_V38_FOLD_PRIOR_ANSWERS;
  const sh = (c: LeadCell | undefined, parent: number) =>
    c && c.n > 0 ? (Math.min(c.bet, c.n) + k * parent) / (c.n + k) : parent;
  const q0 = Math.min(root.bet, root.n) / root.n;
  const q = sh(
    LEAD[`${game}|${street}|${role}|${line}|${pot}`],
    sh(LEAD[`${game}|${street}|${role}|${line}|all`], q0)
  );
  return fin(q) && q >= 0 && q <= 1 ? q : q0;
}
const RIVER_EQ = { small: 1 / 3, big: 1 / 2, mean: 0.4 };
function riverM(
  variant: string,
  ratio: number,
  rec: OmahaLineRecords,
  line: OmahaLineKind
): number {
  const ppl = omahaPeopleFoldMultiplier(variant, 'river', line, ratio);
  if (!rec.river) return ppl.m;
  return omahaFoldMultiplierOnPeople(
    [
      { cell: rec.river.small, eq: RIVER_EQ.small },
      { cell: rec.river.big, eq: RIVER_EQ.big },
    ],
    ppl.m,
    RIVER_EQ.mean,
    OMAHA_STRONG_HAND_CHECK_FOLD_PRIOR_OPPS.river
  ).m;
}
function turnM(
  variant: string,
  pot: OmahaV38PotType,
  ratio: number,
  rec: OmahaLineRecords,
  line: OmahaLineKind
): number {
  const ppl = omahaV38PeopleFoldMultiplier(variant, 'turn', line, pot, ratio);
  return omahaV38RecordMultiplier(variant, 'turn', line, ppl.m, {
    counters: rec.counters,
    turn: rec.turn,
  });
}
const gameOf = (v: string): 'plo4' | 'plo5' | null => {
  const g = String(v ?? '').toLowerCase();
  return g === 'plo4' || g === 'plo5' ? g : null;
};
/**
 * L3/L4 (lead-12 lane line2 2026-12-01): every later-line value comes with its MEASUREMENT ERROR, kept PER CELL: a map
 * cell key -> signed contribution (the value's sensitivity to that cell's parameter x the parameter's SE), first-order
 * through the argmax size. The bet line and the check line read many of the same cells, so the decision's error is
 * taken on the DIFFERENCE per cell before squaring (L4: L3 summed the two lines' variances as if independent).
 * Parameters: a fold cell's multiplier m (relative SE sqrt((1 - p) / (p n)), p the cell's people fold rate, n its
 * answers + the prior's k + his own record answers read; the same cell read at several sizes adds linearly), a lead
 * share q and the raise share (SE sqrt(q (1 - q) / n), n the cell's + k), rho (on its replay node-seeds / 3).
 */
export type OmahaLineErr = Record<string, number>;
export interface OmahaLineValue {
  v: number;
  e: OmahaLineErr;
}
const ZERO = (): OmahaLineValue => ({ v: 0, e: {} });
export function omahaLineErrAdd(dst: OmahaLineErr, src: OmahaLineErr, w: number): OmahaLineErr {
  if (!(w !== 0) || !fin(w)) return dst;
  for (const k in src) {
    const x = src[k] * w;
    if (fin(x)) dst[k] = (dst[k] ?? 0) + x;
  }
  return dst;
}
export function omahaLineErrNorm(e: OmahaLineErr): number {
  let s2 = 0;
  for (const k in e) if (fin(e[k])) s2 += e[k] * e[k];
  return Math.sqrt(s2);
}
const pse = (p: number, n: number): number =>
  n > 0 && fin(p) ? Math.sqrt(Math.max(0, p * (1 - p)) / n) : 0;
/** relative SE of a fold multiplier read on a cell with fold rate p and n_eff answers */
const relM = (p: number, nEff: number): number => {
  if (!(nEff > 0)) return 0;
  const q = Math.min(1 - 0.5 / nEff, Math.max(p, 0.5 / nEff));
  return Math.sqrt((1 - q) / (q * nEff));
};
/** The replay node-seeds behind each OMAHA_LINE_RIVER_REALIZATION share (3 seeds per decision). */
export const OMAHA_LINE_RIVER_REALIZATION_N = {
  plo4: { agg: 225, chk: 168 },
  plo5: { agg: 312, chk: 312 },
} as const;
const RT = {
  get cells(): Readonly<Record<string, { n: number; fold: number; raise?: number }>> {
    return omahaPeopleFoldCells();
  },
};
const recOpps = (r: { small: FoldRec; big: FoldRec } | null): number =>
  r
    ? (r.small && fin(r.small.opps) ? r.small.opps : 0) +
      (r.big && fin(r.big.opps) ? r.big.opps : 0)
    : 0;
type CellRead = { key: string; rel: number };
function riverCell(ctx: OmahaLineContext, ratio: number, line: OmahaLineKind): CellRead {
  const g = String(ctx.variant).toLowerCase();
  const sz = ratio < 0.4 ? 'a<40' : ratio < 0.7 ? 'b40-70' : 'c70-110';
  const k1 = `${g}|river|${line}|${sz}`;
  const key = RT.cells[k1] ? k1 : `${g}|river|all|${sz}`;
  const c = RT.cells[key];
  const n = c?.n ?? 0;
  return {
    key: `fr:${key}`,
    rel: relM(
      n > 0 ? c!.fold / n : 0,
      n + OMAHA_STRONG_HAND_CHECK_FOLD_PRIOR_OPPS.river + recOpps(ctx.rec.river)
    ),
  };
}
function v38CellKey(
  g: string,
  street: OmahaV38FoldStreet,
  line: string,
  pot: string,
  sz: string
): string {
  const a = `${g}|${street}|${line}|${pot}|${sz}`;
  if (T.cells[a]) return a;
  const b = `${g}|${street}|all|${pot}|${sz}`;
  if (T.cells[b]) return b;
  return `${g}|${street}|all|all|${sz}`;
}
function v38Cell(
  g: string,
  street: OmahaV38FoldStreet,
  line: string,
  pot: string,
  sz: string,
  own: number
): CellRead {
  const key = v38CellKey(g, street, line, pot, sz);
  const c = T.cells[key];
  const n = c?.n ?? 0;
  return {
    key: `fv:${key}`,
    rel: relM(n > 0 ? c!.fold / n : 0, n + OMAHA_V38_FOLD_PRIOR_ANSWERS + own),
  };
}
function turnCell(ctx: OmahaLineContext, ratio: number, line: OmahaLineKind): CellRead {
  const own =
    recOpps(ctx.rec.turn) > 0
      ? recOpps(ctx.rec.turn)
      : ctx.rec.counters && fin(ctx.rec.counters.opp)
        ? ctx.rec.counters.opp
        : 0;
  return v38Cell(
    String(ctx.variant).toLowerCase(),
    'turn',
    line,
    ctx.pot,
    omahaV38FoldSizeCell(ratio),
    own
  );
}
/** q and its error: people's chance to wager first-in (omahaV38PeopleLeadShare) on the n of the cell read + k. */
function leadQ(
  ctx: OmahaLineContext,
  street: 'flop' | 'turn' | 'river',
  role: 'first' | 'checkedTo',
  line: OmahaV38FoldLine
): { q: number; key: string; se: number } {
  const g = String(ctx.variant).toLowerCase();
  const q = omahaV38PeopleLeadShare(ctx.variant, street, role, line, ctx.pot);
  const k1 = `${g}|${street}|${role}|${line}|${ctx.pot}`;
  const k2 = `${g}|${street}|${role}|${line}|all`;
  const k3 = `${g}|${street}|${role}|all|all`;
  const key = LEAD[k1] ? k1 : LEAD[k2] ? k2 : k3;
  const n = (LEAD[key]?.n ?? 0) + (key === k3 ? 0 : OMAHA_V38_FOLD_PRIOR_ANSWERS);
  return { q, key: `q:${key}`, se: pse(q, n) };
}
const NOQ = { q: 0, key: '', se: 0 };
/** W_r with its per-cell error: the river option value at pot P, stack S, his line l (see the header). */
export function omahaLineRiverValueSe(
  ctx: OmahaLineContext,
  P: number,
  S: number,
  line: OmahaLineKind
): OmahaLineValue {
  const g = gameOf(ctx.variant);
  if (!g || !fin(P) || !(P > 0) || !fin(S) || !(S > 0)) return ZERO();
  const tag = ctx.riverPriced ? 'rc' : 'live';
  const rho = OMAHA_LINE_RIVER_REALIZATION[tag][g][line];
  const rhoN = OMAHA_LINE_RIVER_REALIZATION_N[g][line] / 3;
  let best = 0;
  let at = { b: 0, f: 0 };
  for (const x of LINE_SIZES) {
    const b = Math.min(x * P, S);
    if (!(b > 0)) continue;
    const f = Math.min(1, (riverM(ctx.variant, b / P, ctx.rec, line) * b) / (P + b));
    const v = f * P - (1 - f) * b;
    if (v > best) {
      best = v;
      at = { b, f };
    }
  }
  if (!(best > 0)) return ZERO();
  const cell = riverCell(ctx, at.b / P, line);
  const e: OmahaLineErr = {};
  e[cell.key] = rho * (P + at.b) * at.f * cell.rel;
  e[`rho:${g}|${line}|${tag}`] = best * pse(rho, rhoN);
  return { v: rho * best, e };
}
export function omahaLineRiverValue(
  ctx: OmahaLineContext,
  P: number,
  S: number,
  line: OmahaLineKind
): number {
  return omahaLineRiverValueSe(ctx, P, S, line).v;
}
const mirror = (l: OmahaV38FoldLine): OmahaV38FoldLine =>
  l === 'agg' ? 'vsAgg' : l === 'vsAgg' ? 'agg' : 'chk';
const qErr = (e: OmahaLineErr, q: { key: string; se: number }, dv: number) => {
  if (q.key && q.se > 0 && fin(dv)) e[q.key] = (e[q.key] ?? 0) + dv * q.se;
};
/** W_t with its per-cell error: the better of his turn bet line and his turn check line at pot P, stack S, line l. */
export function omahaLineTurnValueSe(
  ctx: OmahaLineContext,
  P: number,
  S: number,
  line: OmahaLineKind
): OmahaLineValue {
  if (!gameOf(ctx.variant) || !fin(P) || !(P > 0) || !fin(S) || !(S > 0)) return ZERO();
  const qb = ctx.ip ? leadQ(ctx, 'river', 'first', 'vsAgg') : NOQ;
  let best: OmahaLineValue = ZERO();
  for (const x of LINE_SIZES) {
    const b = Math.min(x * P, S);
    if (!(b > 0)) continue;
    const f = Math.min(1, (turnM(ctx.variant, ctx.pot, b / P, ctx.rec, line) * b) / (P + b));
    const W = omahaLineRiverValueSe(ctx, P + 2 * b, S - b, 'agg');
    const later = (1 - qb.q) * W.v;
    const v = f * P - (1 - f) * b + (1 - f) * later;
    if (v > best.v) {
      const cell = turnCell(ctx, b / P, line);
      const e: OmahaLineErr = {};
      e[cell.key] = (P + b - later) * f * cell.rel;
      omahaLineErrAdd(e, W.e, (1 - f) * (1 - qb.q));
      qErr(e, qb, -(1 - f) * W.v);
      best = { v, e };
    }
  }
  const qc = ctx.ip
    ? leadQ(ctx, 'river', 'first', 'chk')
    : leadQ(ctx, 'turn', 'checkedTo', mirror(line));
  const Wc = omahaLineRiverValueSe(ctx, P, S, 'chk');
  const vc = (1 - qc.q) * Wc.v;
  if (vc > best.v) {
    const e: OmahaLineErr = omahaLineErrAdd({}, Wc.e, 1 - qc.q);
    qErr(e, qc, -Wc.v);
    best = { v: vc, e };
  }
  return best;
}
export function omahaLineTurnValue(
  ctx: OmahaLineContext,
  P: number,
  S: number,
  line: OmahaLineKind
): number {
  return omahaLineTurnValueSe(ctx, P, S, line).v;
}
const nextOf = (street: OmahaV38FoldStreet): 'turn' | 'river' =>
  street === 'flop' ? 'turn' : 'river';
/** The bet line's later value (and error) a CALLED heads-up flop or turn bet keeps: Qb x W_next(pot after the call, stack, agg). */
export function omahaLineBetContinuationSe(
  ctx: OmahaLineContext,
  street: OmahaV38FoldStreet,
  potAfterCall: number,
  stackBehind: number
): OmahaLineValue {
  const qb = ctx.ip ? leadQ(ctx, nextOf(street), 'first', 'vsAgg') : NOQ;
  const W =
    street === 'flop'
      ? omahaLineTurnValueSe(ctx, potAfterCall, stackBehind, 'agg')
      : omahaLineRiverValueSe(ctx, potAfterCall, stackBehind, 'agg');
  const e = omahaLineErrAdd({}, W.e, 1 - qb.q);
  qErr(e, qb, -W.v);
  return { v: (1 - qb.q) * W.v, e };
}
export function omahaLineBetContinuation(
  ctx: OmahaLineContext,
  street: OmahaV38FoldStreet,
  potAfterCall: number,
  stackBehind: number
): number {
  return omahaLineBetContinuationSe(ctx, street, potAfterCall, stackBehind).v;
}
/** The check line's later value (and error): Qc x W_next(P, S, chk); `heroLine` = his line on this street. */
export function omahaLineCheckContinuationSe(
  ctx: OmahaLineContext,
  street: OmahaV38FoldStreet,
  heroLine: OmahaV38FoldLine,
  pot: number,
  stack: number
): OmahaLineValue {
  const qc = ctx.ip
    ? leadQ(ctx, nextOf(street), 'first', 'chk')
    : leadQ(ctx, street, 'checkedTo', mirror(heroLine));
  const W =
    street === 'flop'
      ? omahaLineTurnValueSe(ctx, pot, stack, 'chk')
      : omahaLineRiverValueSe(ctx, pot, stack, 'chk');
  const e = omahaLineErrAdd({}, W.e, 1 - qc.q);
  qErr(e, qc, -W.v);
  return { v: (1 - qc.q) * W.v, e };
}
export function omahaLineCheckContinuation(
  ctx: OmahaLineContext,
  street: OmahaV38FoldStreet,
  heroLine: OmahaV38FoldLine,
  pot: number,
  stack: number
): number {
  return omahaLineCheckContinuationSe(ctx, street, heroLine, pot, stack).v;
}
/** The record answers his fold share reads on this street and line (omahaV38RecordMultiplier). */
function ownAnswers(
  street: OmahaV38FoldStreet,
  line: OmahaV38FoldLine,
  record: OmahaV38FoldRecord
): number {
  if (street === 'flop' && line === 'agg' && record.cbet && fin(record.cbet.opps))
    return record.cbet.opps;
  if (street === 'turn' && record.turn && (record.turn.small || record.turn.big))
    return recOpps(record.turn);
  return record.counters && fin(record.counters.opp) ? record.counters.opp : 0;
}
/**
 * L3/L4: the per-cell error of his fold share f to a first flop/turn wager as omahaV38PeopleFoldShare reads it, per
 * unit of dEV/df: {cell: f x relative SE of the cell's m}.
 */
export function omahaV38PeopleFoldShareErr(
  variant: string,
  street: OmahaV38FoldStreet,
  line: OmahaV38FoldLine,
  pot: OmahaV38PotType,
  record: OmahaV38FoldRecord,
  potFacing: number,
  wager: number,
  f: number
): OmahaLineErr {
  const g = String(variant ?? '').toLowerCase();
  if ((g !== 'plo4' && g !== 'plo5') || !(potFacing > 0) || !(wager > 0) || !fin(f)) return {};
  const cell = v38Cell(
    g,
    street,
    line,
    pot,
    omahaV38FoldSizeCell(wager / potFacing),
    ownAnswers(street, line, record)
  );
  return { [cell.key]: f * cell.rel };
}
/**
 * L4 (lead-12 lane line2 2026-12-01): PEOPLE's measured share of first heads-up flop/turn wagers that the answer
 * RAISES, in the cell L reads (line | pot | size shrunk to pot | size, size and the street's size cell by k), with the
 * cell key and its SE. Null outside PLO4/PLO5.
 */
export function omahaV38PeopleRaiseShare(
  variant: string,
  street: OmahaV38FoldStreet,
  line: OmahaV38FoldLine,
  pot: OmahaV38PotType,
  ratio: number
): { rho: number; key: string; se: number } | null {
  const g = String(variant ?? '').toLowerCase();
  if ((g !== 'plo4' && g !== 'plo5') || !(ratio > 0)) return null;
  let i = SIZES.indexOf(omahaV38FoldSizeCell(ratio));
  while (i > 0 && !T.cells[`${g}|${street}|all|all|${SIZES[i]}`]) i--;
  const sz = SIZES[i];
  const all = T.cells[`${g}|${street}|all|all|${sz}`];
  if (!all || !(all.n > 0)) return null;
  const k = OMAHA_V38_FOLD_PRIOR_ANSWERS;
  const sh = (c: PeopleCell | undefined, parent: number) =>
    c && c.n > 0 ? (Math.min(c.raise, c.n) + k * parent) / (c.n + k) : parent;
  const r0 = Math.min(all.raise, all.n) / all.n;
  const rPot = sh(T.cells[`${g}|${street}|all|${pot}|${sz}`], r0);
  const rho = sh(T.cells[`${g}|${street}|${line}|${pot}|${sz}`], rPot);
  const key = v38CellKey(g, street, line, pot, sz);
  const n = (T.cells[key]?.n ?? 0) + (key === `${g}|${street}|all|all|${sz}` ? 0 : k);
  return fin(rho) && rho >= 0 && rho <= 1 ? { rho, key: `rs:${key}`, se: pse(rho, n) } : null;
}
