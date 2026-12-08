/**
 * THE NLH CASH FLOP FIRST BET IS PRICED (PLO-OWNER lead-14 worker NLHFLOP, 2026-12-03; option holdemFlopFirstBetIsPriced,
 * default OFF, read `=== true`). Owner 5:49 PM CST Dec 3: "there are never supposed to be random coin flips"; every
 * decision from math, ranges, equity, EV and the opponent's measured record; no blanket rule.
 *
 * WHAT IT REPLACES. NLH cash (table and Lightning), one board, two cards, no limit, FLOP, the Horse's first bet of the
 * flop with nothing to call, exactly one live opponent. HorseLogic.decidePostflop reached one of five coin flips here: the
 * flop/turn bluff table (R1), the thin value roll (V7), the generic c-bet roll, the semi-bluff roll and the heads-up
 * pure-bluff roll, each with its own size jitter. With the option on, the FIRST of those sites the node reaches asks
 * this price before any draw, and the answer is final for the brain: a bet of the priced size, or a check.
 *
 * THE PRICE (pots; P = 1, B = the candidate share of the pot, from HOLDEM_FLOP_FIRST_BET_SIZES, legal only):
 *   f(B)  his fold: people's measured fold to a heads-up NLH cash flop first wager by his preflop line and the size band
 *         (HorseHoldemFlopFirstBetPeopleFold.json, people's answers only, a copy of the table fitted for
 *         holdemBluffRollIsPricedOnPeople, Oct 1 - Nov 22), scaled by HIS own decayed record of folds to a bet, each
 *         step shrunk with k pseudo-answers; the anchor is equilibrium B / (1 + B). se_f from the answers behind it.
 *   r(B)  his raise share: the cell's raises shrunk to people's pooled flop raise share.
 *   e     the Horse's equity against his range, the one decidePostflop already measured (no new range read).
 *   value share when called: the part of e left against his calling hands, c = 1 - f - r,
 *         c w = min(e, max(e - f - r, c d)), d = the Horse's own two-card draw floor from its outs (deterministic).
 *   EV(bet) = f + c w (1 + 2B) - c B - r B ;   EV(check) = e ;   G(B) = EV(bet) - EV(check).
 *   err(B) = se_f (1 + B) + se_e max(1, 2B), se_e = sqrt(e (1 - e) / N), N the brain's Monte Carlo iterations.
 * Bet B* = argmax G - err when G(B*) - err(B*) > 0, else check. Thin value is the same formula. No draw anywhere.
 */
import tables from './HorseHoldemFlopFirstBetPeopleFold.json' with { type: 'json' };
import type { Card, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { scoreHoldem } from './HorseEval.js';

interface PeopleCell {
  n: number;
  fold: number;
  raise: number;
  eq: number;
}
const T = tables as unknown as { version: string; cells: Record<string, PeopleCell> };
export const HOLDEM_FLOP_FIRST_BET_TABLE_VERSION: string = T.version;

/** Pseudo-answers of every shrink step (the table fit's between-player prior strength). */
export const HOLDEM_FLOP_FIRST_BET_PRIOR_OPPS = 25.6;
/** Pseudo-answers at people's pooled flop raise share behind a cell's raise share. */
export const HOLDEM_FLOP_FIRST_BET_RAISE_PRIOR = 10;
/** The candidate sizes, as a share of the pot before the bet. */
export const HOLDEM_FLOP_FIRST_BET_SIZES: readonly number[] = Object.freeze([0.33, 0.5, 0.75]);

/** The roll sites the price stands in for. */
export type HoldemFlopFirstBetSite = 'r1' | 'thin' | 'cbet' | 'semibluff' | 'purebluff';

export type HoldemFlopLine = 'agg' | 'vsAgg' | 'chk';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp01 = (x: number) => (fin(x) ? Math.max(0, Math.min(1, x)) : 0);

export function holdemFlopSizeBand(ratio: number): string {
  return ratio < 0.4 ? 'a<40' : ratio < 0.7 ? 'b40-70' : ratio <= 1.1 ? 'c70-110' : 'd>110';
}

function shrink(cell: PeopleCell | undefined, k: number, parent: number): number {
  if (!cell || !(cell.n > 0) || !(cell.eq > 0)) return parent;
  const g = cell.eq / cell.n;
  const m = (Math.min(cell.fold, cell.n) + k * g * parent) / (cell.eq + k * g);
  return fin(m) && m >= 0 ? m : parent;
}

/** The flop line of the player at `seat`: agg he made the last preflop raise, vsAgg another player did, chk nobody. */
export function holdemFlopLineOf(
  history: ReadonlyArray<{ seat: number; stage?: unknown; action?: unknown }> | undefined,
  seat: number
): HoldemFlopLine {
  let last: number | null = null;
  for (const a of Array.isArray(history) ? history : []) {
    const act = String(a.action);
    if (String(a.stage) === 'preflop' && (act === 'raise' || act === 'all_in')) last = a.seat;
  }
  return last === null ? 'chk' : last === seat ? 'agg' : 'vsAgg';
}

/** His fold to a first flop wager of `ratio` x pot (bettor's line), with its standard error. */
export function holdemFlopFirstBetFold(
  line: HoldemFlopLine,
  ratio: number,
  record: { folds: number; opps: number } | null
): { fold: number; se: number } {
  if (!fin(ratio) || !(ratio > 0)) return { fold: 0.01, se: 0.5 };
  const k = HOLDEM_FLOP_FIRST_BET_PRIOR_OPPS;
  const band = holdemFlopSizeBand(ratio);
  const all = T.cells[`flop|all|${band}`];
  const mSize = shrink(all, k, 1);
  const lineCell = T.cells[`flop|${line}|${band}`];
  const mPeople = shrink(lineCell, k, mSize);
  const nPeople = lineCell && lineCell.n > 0 ? lineCell.n : (all?.n ?? 0);
  let m = mPeople;
  let nOwn = 0;
  if (record && fin(record.folds) && fin(record.opps) && record.opps > 0 && record.folds >= 0) {
    const c = T.cells['flop|all|all'];
    const g = c && c.n > 0 && c.eq > 0 ? c.eq / c.n : 0.3;
    const M = shrink(c, k, 1);
    const own = (Math.min(record.folds, record.opps) + k * g * M) / (record.opps * g + k * g);
    const mm = M > 0 ? (mPeople * own) / M : mPeople;
    if (fin(mm) && mm >= 0) {
      m = mm;
      nOwn = record.opps;
    }
  }
  const fold = Math.max(0.01, Math.min(0.95, (m * ratio) / (1 + ratio)));
  const n = nPeople + nOwn + k;
  return { fold, se: Math.sqrt((fold * (1 - fold)) / n) };
}

/** His raise share to a first flop wager of `ratio` x pot (people's cell shrunk to people's pooled flop share). */
export function holdemFlopFirstBetRaise(line: HoldemFlopLine, ratio: number): number {
  if (!fin(ratio) || !(ratio > 0)) return 0;
  const pooled = T.cells['flop|all|all'];
  const base = pooled && pooled.n > 0 ? pooled.raise / pooled.n : 0;
  const band = holdemFlopSizeBand(ratio);
  const cell = T.cells[`flop|${line}|${band}`] ?? T.cells[`flop|all|${band}`];
  const n = cell?.n ?? 0;
  const k = HOLDEM_FLOP_FIRST_BET_RAISE_PRIOR;
  return clamp01(((cell?.raise ?? 0) + k * base) / (n + k));
}

const RANKS = '23456789TJQKA';
const SUITS: Card['suit'][] = ['hearts', 'diamonds', 'clubs', 'spades'];

/**
 * The Horse's outs on the flop: an unseen card that lifts its own hand category, except a card that pairs the board
 * and leaves it at two pair or less (the board's improvement, not the Horse's). Deterministic.
 */
export function holdemFlopOuts(hole: readonly Card[], board: readonly Card[]): number {
  if (!Array.isArray(hole) || !Array.isArray(board) || hole.length !== 2 || board.length !== 3)
    return 0;
  const seen = new Set([...hole, ...board].map((c) => c.rank + c.suit));
  if (seen.size !== 5) return 0;
  const now = scoreHoldem([...hole, ...board], 5, false) >> 20;
  const boardRanks = new Set(board.map((c) => c.rank));
  let outs = 0;
  for (const r of RANKS)
    for (const s of SUITS) {
      if (seen.has(r + s)) continue;
      const c: Card = { rank: r as Card['rank'], suit: s };
      const cat = scoreHoldem([...hole, ...board, c], 6, false) >> 20;
      if (cat <= now) continue;
      if (boardRanks.has(c.rank) && cat <= 2) continue;
      outs++;
    }
  return outs;
}

/** Two cards to come: the chance at least one of `outs` arrives. */
export function holdemFlopDrawFloor(outs: number): number {
  const k = fin(outs) ? Math.max(0, Math.min(47, Math.floor(outs))) : 0;
  return 1 - ((47 - k) * (46 - k)) / (47 * 46);
}

/** G(B) in pots: the bet's expected gain over the check (see the header). */
export function holdemFlopFirstBetGain(
  fold: number,
  raise: number,
  equity: number,
  drawFloor: number,
  ratio: number
): number {
  if (!fin(fold) || !fin(raise) || !fin(equity) || !fin(drawFloor) || !fin(ratio) || !(ratio > 0))
    return 0;
  const f = clamp01(fold);
  const r = Math.min(clamp01(raise), 1 - f);
  const e = clamp01(equity);
  const c = Math.max(0, 1 - f - r);
  const cw = Math.min(e, Math.max(e - f - r, c * clamp01(drawFloor), 0));
  return f + cw * (1 + 2 * ratio) - c * ratio - r * ratio - e;
}

export interface HoldemFlopFirstBetVerdict {
  /** the size to bet (share of the pot), or null: check */
  ratio: number | null;
  /** G - err at the pick (or the best candidate when it checks) */
  score: number;
  fold: number | null;
}

/** The verdict: the size to bet or the check. `maxRatio`: largest legal share of pot; `minRatio`: min-bet floor. */
export function holdemFlopFirstBetVerdict(args: {
  line: HoldemFlopLine;
  record: { folds: number; opps: number } | null;
  equity: number;
  iterations: number;
  drawFloor: number;
  maxRatio: number;
  minRatio?: number;
}): HoldemFlopFirstBetVerdict {
  if (
    !fin(args.equity) ||
    typeof args.maxRatio !== 'number' ||
    Number.isNaN(args.maxRatio) ||
    !(args.maxRatio > 0)
  ) {
    return { ratio: null, score: 0, fold: null };
  }
  const lo =
    typeof args.minRatio === 'number' && !Number.isNaN(args.minRatio) && args.minRatio > 0
      ? args.minRatio
      : 0;
  const e = clamp01(args.equity);
  const n = fin(args.iterations) && args.iterations > 0 ? args.iterations : 120;
  const seE = Math.sqrt((e * (1 - e)) / n);
  let best: { ratio: number; score: number; fold: number } | null = null;
  for (const ratio of HOLDEM_FLOP_FIRST_BET_SIZES) {
    if (!(ratio <= args.maxRatio + 1e-9) || ratio < lo - 1e-9) continue;
    const { fold, se } = holdemFlopFirstBetFold(args.line, ratio, args.record);
    const raise = holdemFlopFirstBetRaise(args.line, ratio);
    const g = holdemFlopFirstBetGain(fold, raise, e, args.drawFloor, ratio);
    const score = g - se * (1 + ratio) - seE * Math.max(1, 2 * ratio);
    if (fin(score) && (!best || score > best.score + 1e-12)) best = { ratio, score, fold };
  }
  if (!best) return { ratio: null, score: 0, fold: null };
  return best.score > 1e-9 ? best : { ratio: null, score: best.score, fold: best.fold };
}

/** NLH cash, one board, two cards, no limit, heads-up, the flop, nothing to call. */
export function holdemFlopFirstBetInScope(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  vi: { isOmaha: boolean; isShortDeck: boolean; isFixedLimit: boolean; holeCount: number },
  opponents: number,
  tournament: boolean,
  facingBet: boolean
): boolean {
  if (opponents !== 1 || tournament || gs.tournament != null || facingBet) return false;
  if (gs.stage !== 'flop' || (gs.communityCards?.length ?? 0) !== 3) return false;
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
