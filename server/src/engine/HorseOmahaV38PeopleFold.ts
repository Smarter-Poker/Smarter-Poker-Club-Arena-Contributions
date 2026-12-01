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
 */
import tables from './HorseOmahaV38PeopleFoldTables.json' with { type: 'json' };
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
 * THE LINE (omahaFlopTurnBluffIsLinePriced, PLO-OWNER lead-11 lane bluff job C 2026-11-29). When a heads-up flop or
 * turn bet is called, the Horse can still win the pot by folding him out later. The value of that option, given the
 * pot after the call P and the stack left S:
 *     river:  V_r(P) = max(0, max_b [ f_r(b) P - (1 - f_r(b)) b ])
 *     turn:   V_t(P) = max(0, max_b [ f_t(b) P - (1 - f_t(b)) b + (1 - f_t(b)) V_r(P + 2b) ])
 * b over the bet sizes 0.33 / 0.5 / 0.75 / 1 pot (pot limit; never above S), f(b) = m x b / (P + b) his fold share to
 * a barrel: m his own first-wager fold record on that street (small / big) shrunk to PEOPLE's measured heads-up
 * answers to a barrel (the bettor made the last wager of the street before: turn = HorseOmahaV38PeopleFoldTables
 * 'agg' cell by pot type and size; river = HorseOmahaPeopleFoldTables 'agg' cell by size), shrunk to equilibrium
 * m = 1. Zero when every barrel loses: he can always check behind and give up. A flop bet reads V_t, a turn bet V_r.
 * The engine credits it only on the share of the called range the hero is behind. Pure; no identity input.
 */
const LINE_SIZES = [0.33, 0.5, 0.75, 1] as const;
type FoldRec = { folds: number; opps: number } | null;
export interface OmahaLineRecords {
  turn: { small: FoldRec; big: FoldRec } | null;
  river: { small: FoldRec; big: FoldRec } | null;
  counters: { hit: number; opp: number } | null;
}
const RIVER_EQ = { small: 1 / 3, big: 1 / 2, mean: 0.4 };
function riverM(variant: string, ratio: number, rec: OmahaLineRecords): number {
  const ppl = omahaPeopleFoldMultiplier(variant, 'river', 'agg', ratio);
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
  rec: OmahaLineRecords
): number {
  const ppl = omahaV38PeopleFoldMultiplier(variant, 'turn', 'agg', pot, ratio);
  return omahaV38RecordMultiplier(variant, 'turn', 'agg', ppl.m, {
    counters: rec.counters,
    turn: rec.turn,
  });
}
export function omahaLineRiverValue(
  variant: string,
  P: number,
  S: number,
  rec: OmahaLineRecords
): number {
  if (!fin(P) || !(P > 0) || !fin(S) || !(S > 0)) return 0;
  let best = 0;
  for (const x of LINE_SIZES) {
    const b = Math.min(x * P, S);
    if (!(b > 0)) continue;
    const f = Math.min(1, (riverM(variant, b / P, rec) * b) / (P + b));
    best = Math.max(best, f * P - (1 - f) * b);
  }
  return best;
}
export function omahaLineTurnValue(
  variant: string,
  pot: OmahaV38PotType,
  P: number,
  S: number,
  rec: OmahaLineRecords
): number {
  if (!fin(P) || !(P > 0) || !fin(S) || !(S > 0)) return 0;
  let best = 0;
  for (const x of LINE_SIZES) {
    const b = Math.min(x * P, S);
    if (!(b > 0)) continue;
    const f = Math.min(1, (turnM(variant, pot, b / P, rec) * b) / (P + b));
    const later = omahaLineRiverValue(variant, P + 2 * b, S - b, rec);
    best = Math.max(best, f * P - (1 - f) * b + (1 - f) * later);
  }
  return best;
}
/** The continuation a called bet on `street` keeps: the turn-and-river value from the flop, the river value from the turn. */
export function omahaLineContinuationValue(
  variant: string,
  street: OmahaV38FoldStreet,
  pot: OmahaV38PotType,
  potAfterCall: number,
  stackBehind: number,
  rec: OmahaLineRecords
): number {
  return street === 'flop'
    ? omahaLineTurnValue(variant, pot, potAfterCall, stackBehind, rec)
    : omahaLineRiverValue(variant, potAfterCall, stackBehind, rec);
}
