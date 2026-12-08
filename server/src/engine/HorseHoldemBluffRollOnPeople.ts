/**
 * THE HOLD'EM BLUFF ROLLS ARE PRICED ON PEOPLE'S FOLD (PLO-OWNER lead-14 worker VALUE-RANDVAL, 2026-12-03; option
 * holdemBluffRollIsPricedOnPeople, default OFF, read `=== true`). The v2 design of holdemBluffRollIsPriced (v1 graded
 * once, Evidence NOT MET, never shipped: it handed the roll sites to the hold'em opening price, which reads two line
 * ranges and fills their equities per decision, 3.2-3.4 x the roll path's cost, and whose bluff leg (his record ->
 * equilibrium, blocker or range edge) bet about half of the air hands the pure-bluff roll reached).
 *
 * WHAT IT DOES. NLH cash (table and Lightning), one board, two cards, no limit, heads-up, nothing to call. At the
 * generic c-bet roll of HorseLogic.decidePostflop on the FLOP, and at the heads-up pure-bluff roll (equity < 0.3) on
 * every street, no roll. For each candidate size B in {0.33, 0.5, 0.75} x the pot P:
 *
 *   f(B)  his fold: PEOPLE's measured fold to a heads-up first wager of that street, line and size (flop: this file's
 *         table, people's answers only, by the bettor's preflop line; turn: HorseHoldemPeopleTurnFold; river:
 *         HorseHoldemPeopleRiverFold), scaled by his own record the way those modules scale it, never the Horse
 *         population; the anchor is equilibrium B / (P + B).
 *   e     the site's own equity (decidePostflop already measured it; nothing new is read).
 *   G(B)  the lower bound of the bet's gain over the check, his folds taking the hands the Horse beats first:
 *             G = f P + max(0, e - f)(P + 2B) - (1 - f) B - e P
 *
 * It bets the size with the largest G(B) - se_f (P + B) when that is above zero (se_f the standard error of his fold
 * on the people answers, his answers and the prior's pseudo-answers behind it, dG/df <= P + B), and checks otherwise.
 * No draw, no range read, no equity fill: a few table lookups per decision. Off or unset: byte-identical.
 */
import tables from './HorseHoldemPeopleFlopFoldTables.json' with { type: 'json' };
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  HOLDEM_PEOPLE_TURN_RECORD_BIG_ABOVE,
  holdemPeopleTurnFold,
  holdemPeopleTurnFoldMultiplier,
  holdemPeopleTurnFoldSe,
  holdemPeopleTurnLineOf,
  holdemTurnFoldMultiplierOnPeople,
} from './HorseHoldemPeopleTurnFold.js';
import {
  HOLDEM_PEOPLE_RIVER_RECORD_BIG_ABOVE,
  holdemPeopleRiverFold,
  holdemPeopleRiverFoldMultiplier,
  holdemPeopleRiverFoldSe,
  holdemPeopleRiverLineOf,
  holdemPeopleRiverRecordEqFold,
  holdemRiverFoldMultiplierOnPeople,
} from './HorseHoldemPeopleRiverFold.js';

interface PeopleCell {
  n: number;
  fold: number;
  raise: number;
  eq: number;
}
const T = tables as unknown as { version: string; cells: Record<string, PeopleCell> };
export const HOLDEM_PEOPLE_FLOP_FOLD_VERSION: string = T.version;

/**
 * Pseudo-answers of every flop shrink step: the measured between-player prior strength of the flop fold
 * (beta-binomial method of moments on people with at least 5 answers, scripts/ops/holdem-people-flop-fold-fit.mjs:
 * 25.6 for the 40-70% cell on 19 people, 11.9 for 70-110% on 9; the larger is used, the turn and river rule).
 */
export const HOLDEM_PEOPLE_FLOP_FOLD_PRIOR_OPPS = 25.6;

/** The candidate sizes, as a share of the pot before the bet. */
export const HOLDEM_BLUFF_ROLL_ON_PEOPLE_SIZES: readonly number[] = Object.freeze([
  0.33, 0.5, 0.75,
]);

/** The bettor's flop line: agg he made the last raise of the preflop; vsAgg the other player did; chk nobody did. */
export type HoldemPeopleFlopLine = 'agg' | 'vsAgg' | 'chk';

/** The roll sites the option prices. */
export type HoldemBluffRollOnPeopleSite = 'cbet' | 'purebluff';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** The size cell of a bet of `ratio` x pot. */
export function holdemPeopleFlopSizeCell(ratio: number): string {
  return ratio < 0.4 ? 'a<40' : ratio < 0.7 ? 'b40-70' : ratio <= 1.1 ? 'c70-110' : 'd>110';
}

function shrink(cell: PeopleCell | undefined, k: number, parent: number): number {
  if (!cell || !(cell.n > 0) || !(cell.eq > 0)) return parent;
  const g = cell.eq / cell.n;
  const m = (Math.min(cell.fold, cell.n) + k * g * parent) / (cell.eq + k * g);
  return fin(m) && m >= 0 ? m : parent;
}

/** People's flop fold multiplier for this line and size, and the people answers behind it (0: the anchor alone). */
export function holdemPeopleFlopFoldMultiplier(
  line: HoldemPeopleFlopLine | null,
  ratio: number
): { m: number; n: number } {
  if (!(ratio > 0)) return { m: 1, n: 0 };
  const k = HOLDEM_PEOPLE_FLOP_FOLD_PRIOR_OPPS;
  const size = holdemPeopleFlopSizeCell(ratio);
  const all = T.cells[`flop|all|${size}`];
  if (!all) return { m: 1, n: 0 };
  const mSize = shrink(all, k, 1);
  const lineCell = line ? T.cells[`flop|${line}|${size}`] : undefined;
  return {
    m: line ? shrink(lineCell, k, mSize) : mSize,
    n: line && lineCell && lineCell.n > 0 ? lineCell.n : all.n,
  };
}

/**
 * His flop multiplier: people's `mPeople` scaled by his own decayed record of folds to a bet (unsized, every street)
 * against people's all-sizes flop cell, the turn module's unsized rule. n = his answers read.
 */
export function holdemFlopFoldMultiplierOnPeople(
  record: { folds: number; opps: number } | null | undefined,
  mPeople: number
): { m: number; n: number } {
  const base = fin(mPeople) && mPeople >= 0 ? mPeople : 1;
  if (!record || !fin(record.folds) || !fin(record.opps) || !(record.opps > 0) || record.folds < 0)
    return { m: base, n: 0 };
  const c = T.cells['flop|all|all'];
  const g = c && c.n > 0 && c.eq > 0 ? c.eq / c.n : 0.3;
  const k = HOLDEM_PEOPLE_FLOP_FOLD_PRIOR_OPPS;
  const M = shrink(c, k, 1);
  const own = (Math.min(record.folds, record.opps) + k * g * M) / (record.opps * g + k * g);
  const m = M > 0 ? (base * own) / M : base;
  return fin(m) && m >= 0 ? { m, n: record.opps } : { m: base, n: 0 };
}

/** The flop line of the player at `seat` from the public action of the preflop. */
export function holdemPeopleFlopLineOf(
  history: ReadonlyArray<{ seat: number; stage?: unknown; action?: unknown }> | undefined,
  seat: number
): HoldemPeopleFlopLine {
  let last: number | null = null;
  for (const a of Array.isArray(history) ? history : []) {
    const act = String(a.action);
    if (String(a.stage) === 'preflop' && (act === 'raise' || act === 'all_in')) last = a.seat;
  }
  return last === null ? 'chk' : last === seat ? 'agg' : 'vsAgg';
}

/** His records the price reads (public answers only). */
export interface HoldemBluffRollRecords {
  /** his decayed record of folds to a bet (every street, unsized) */
  recent: { folds: number; opps: number } | null;
  /** his lifetime first-answer record of this street by size (turn, river), from OPPONENT-HUD */
  lifetime: {
    foldSmall: { folds: number; opps: number } | null;
    foldBig: { folds: number; opps: number } | null;
  } | null;
  /** his decayed river response record (river only): folds of opps answers to a river wager */
  riverRecent: { folds: number; opps: number } | null;
}

/** His fold to a first wager of `ratio` x pot on this street, and the answers behind it. */
export function holdemBluffRollPeopleFold(
  street: 'flop' | 'turn' | 'river',
  history: ReadonlyArray<{ seat: number; stage?: unknown; action?: unknown }> | undefined,
  seat: number,
  ratio: number,
  recs: HoldemBluffRollRecords
): { fold: number; se: number } {
  if (!fin(ratio) || !(ratio > 0)) return { fold: 0.01, se: 0.5 };
  const bet = ratio;
  const pot = 1;
  if (street === 'flop') {
    const ppl = holdemPeopleFlopFoldMultiplier(holdemPeopleFlopLineOf(history, seat), ratio);
    const own = holdemFlopFoldMultiplierOnPeople(recs.recent, ppl.m);
    const fold = Math.max(0.01, Math.min(0.95, (own.m * bet) / (pot + bet)));
    const n = ppl.n + own.n + HOLDEM_PEOPLE_FLOP_FOLD_PRIOR_OPPS;
    return { fold, se: Math.sqrt((fold * (1 - fold)) / n) };
  }
  if (street === 'turn') {
    const ppl = holdemPeopleTurnFoldMultiplier(holdemPeopleTurnLineOf(history, seat), ratio);
    const rec = recs.lifetime;
    const own =
      !rec?.foldSmall && !rec?.foldBig && recs.recent
        ? holdemTurnFoldMultiplierOnPeople(recs.recent, ratio, ppl.m, true)
        : holdemTurnFoldMultiplierOnPeople(
            ratio > HOLDEM_PEOPLE_TURN_RECORD_BIG_ABOVE ? rec?.foldBig : rec?.foldSmall,
            ratio,
            ppl.m
          );
    const fold = holdemPeopleTurnFold(own.m, bet, pot);
    return { fold, se: holdemPeopleTurnFoldSe(fold, ppl.n + own.n) };
  }
  const ppl = holdemPeopleRiverFoldMultiplier(holdemPeopleRiverLineOf(history, seat), ratio);
  const rec = recs.lifetime;
  const gAll = (holdemPeopleRiverRecordEqFold(false) + holdemPeopleRiverRecordEqFold(true)) / 2;
  const own =
    !rec?.foldSmall && !rec?.foldBig && recs.riverRecent
      ? holdemRiverFoldMultiplierOnPeople(recs.riverRecent, ratio, ppl.m, gAll)
      : holdemRiverFoldMultiplierOnPeople(
          ratio > HOLDEM_PEOPLE_RIVER_RECORD_BIG_ABOVE ? rec?.foldBig : rec?.foldSmall,
          ratio,
          ppl.m
        );
  const fold = holdemPeopleRiverFold(own.m, bet, pot);
  return { fold, se: holdemPeopleRiverFoldSe(fold, ppl.n + own.n) };
}

/** The lower bound of a bet's gain over the check, in pots (see the header). */
export function holdemBluffRollGainLowerBound(fold: number, equity: number, ratio: number): number {
  if (!fin(fold) || !fin(equity) || !fin(ratio) || !(ratio > 0)) return 0;
  const f = Math.max(0, Math.min(1, fold));
  const e = Math.max(0, Math.min(1, equity));
  return f + Math.max(0, e - f) * (1 + 2 * ratio) - (1 - f) * ratio - e;
}

/**
 * The verdict at a site: the size to bet (share of the pot) or null for the check. `maxRatio` caps the candidate
 * sizes at his and the Horse's stacks (a size above it is not offered); `minRatio` floors them at the legal min bet.
 */
export function holdemBluffRollOnPeopleVerdict(
  street: 'flop' | 'turn' | 'river',
  history: ReadonlyArray<{ seat: number; stage?: unknown; action?: unknown }> | undefined,
  seat: number,
  equity: number,
  recs: HoldemBluffRollRecords,
  maxRatio: number,
  minRatio = 0
): { ratio: number | null; score: number } {
  if (!fin(equity) || typeof maxRatio !== 'number' || Number.isNaN(maxRatio) || !(maxRatio > 0)) {
    return { ratio: null, score: 0 };
  }
  const lo = typeof minRatio === 'number' && !Number.isNaN(minRatio) && minRatio > 0 ? minRatio : 0;
  let best: { ratio: number; score: number } | null = null;
  for (const r of HOLDEM_BLUFF_ROLL_ON_PEOPLE_SIZES) {
    if (!(r <= maxRatio + 1e-9) || r < lo - 1e-9) continue;
    const { fold, se } = holdemBluffRollPeopleFold(street, history, seat, r, recs);
    const score = holdemBluffRollGainLowerBound(fold, equity, r) - se * (1 + r);
    if (fin(score) && score > 1e-9 && (!best || score > best.score + 1e-12))
      best = { ratio: r, score };
  }
  return best ? best : { ratio: null, score: 0 };
}

/** NLH cash, one board, two cards, no limit, heads-up. */
export function holdemBluffRollOnPeopleInScope(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: { isOmaha: boolean; isShortDeck: boolean; isFixedLimit: boolean; holeCount: number },
  opponents: number,
  tournament: boolean
): boolean {
  if (opponents !== 1 || tournament || gs.tournament != null) return false;
  if (String(gs.gameVariant ?? '').toLowerCase() !== 'nlh') return false;
  if (vi.isOmaha || vi.isShortDeck || vi.isFixedLimit || vi.holeCount !== 2) return false;
  if (gs.bombPot === true || gs.allInOrFold === true || gs.wagersCapped === true) return false;
  const mb = gs as {
    boardCount?: number;
    communityCards2?: readonly unknown[];
    communityCards3?: readonly unknown[];
  };
  if (
    (mb.boardCount ?? 1) > 1 ||
    (mb.communityCards2?.length ?? 0) > 0 ||
    (mb.communityCards3?.length ?? 0) > 0
  )
    return false;
  return Array.isArray(player.cards) && player.cards.length === 2;
}
