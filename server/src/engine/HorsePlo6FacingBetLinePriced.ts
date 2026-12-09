/**
 * PLO6 FACING A BET IS PRICED AGAINST THE BETTOR'S LINE (option `plo6FacingBetIsLinePriced`, default OFF, read `=== true`;
 * PLO lead-16 worker plo6-facing, 2026-12-08).
 *
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is to be audited and improved fully. That order supersedes every
 * earlier "PLO6 never" note (owner 2026-11-19 8:27 PM). Lead ruling the same day: the PLO6 paired-board fold
 * (`ploPairedBoardMustFold`) and the V58/V59 random-hand river fold (`plo6RiverNutDiscipline`) are fixed rules that
 * override the price and are in scope to be replaced by priced decisions.
 *
 * ROOT CAUSE (docs/horse-root-causes.d/plo6-river-and-paired-board-folds-ignored-the-bettor-and-the-price.md). A PLO6
 * turn or river decision facing a wager was taken by category rules: V58/V59 fold when ONE RANDOM six-card hand beats
 * the Horse 15% (paired board) or 30% (unpaired) of the time and the price is over 0.10, whoever bet and whatever the
 * size; the paired-board fold folds anything below a full house to a committing wager whatever the price. A random
 * hand is not a betting range: the rule folded medium hands to small bets (folds 73-85% where break-even is 20-52%)
 * and called with the second-best hand of the same class against big bets (calls won 17.2%, n 58, against 24% needed).
 *
 * WHAT IT DOES. In its scope (PLO6 cash, table or Lightning, one board, no bomb pot, no All-In-Or-Fold, no hi-lo,
 * pot-limit, the turn or the river, facing a bet or a raise, heads-up or multiway) the Horse's final fold, call or
 * raise is priced by its equity against the opponents' line-conditioned ranges versus the actual price:
 *  - the bettor's range: the top `valueShare` of unseen six-card holdings by made-hand score on this board with
 *    weight 1 - `priorBluff`, and the rest of the holdings with weight `priorBluff`. Both numbers come from the
 *    bettor's public line through `plo6V2Spot` (street, size, raise, barrels, pot type, paired board, jam,
 *    multiway): the board-and-line range. No people-measured cell qualifies (every PLO6 people turn/river wager cell
 *    of 30 days has one player over a third and the top three over two thirds), so none is read;
 *  - every other live opponent (a caller of this wager, an earlier all-in, or a player still to act, counted as a
 *    caller so a multiway call is never priced as if he folds): the top min(0.6, 2 x valueShare) of holdings;
 *  - equity: river exact per sampled holding set; turn over a sampled river card, no later betting, times 0.9 out of
 *    position (unmeasured constant, stated in the authority doc);
 *  - price = call / (winnable pot + call). Fold -> call when equity - price > band; call -> fold and raise -> fold when
 *    price - equity > band; raise -> call when the raise is not a value raise (heads-up: equity against the top half
 *    of the value region below 0.5 by more than the band; multiway: equity below 0.5 by more than the band). It never
 *    makes a raise. Band = max(0.01, 2 x the estimate's own standard error): inside it the decision it was given stands.
 * When on, V58/V59 and the paired-board fold do not run on PLO6 turn/river decisions in this scope.
 *
 * The estimate is node-seeded (the Horse's cards, the board and the line), never the brain RNG: a replay of a node
 * answers the same. Pure: no opponent memory, no identity, no telemetry, no hidden card.
 */
import type { Card, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { scoreOmahaHi, scoreOmahaHiPartial } from './HorseEval.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';
import { plo6V2Spot } from './HorsePlo6FacingBetPricedV2.js';

export type Plo6LinePricedStreet = 'turn' | 'river';

/** Uniform holdings scored to place the region thresholds and, heads-up on the river, to read the equity. */
export const PLO6_LINE_PRICED_REGION_SAMPLES = 40_000;
/** River-scored (holding set, river card) samples on the turn: value stratum and rest stratum (divided by opponents). */
export const PLO6_LINE_PRICED_TURN_VALUE_SAMPLES = 1_400;
export const PLO6_LINE_PRICED_TURN_REST_SAMPLES = 400;
/** Multiway river samples per stratum. */
export const PLO6_LINE_PRICED_RIVER_MW_SAMPLES = 6_000;
/** Turn equity realization out of position with chips behind (unmeasured). */
export const PLO6_LINE_PRICED_TURN_OOP_REALIZATION = 0.9;
/** The smallest band; the band is max(this, 2 x standard error). */
export const PLO6_LINE_PRICED_MIN_BAND = 0.01;
/** The calling range of every non-bettor opponent: top min(cap, factor x valueShare). */
export const PLO6_LINE_PRICED_CALLER_FACTOR = 2;
export const PLO6_LINE_PRICED_CALLER_CAP = 0.6;

export interface Plo6LinePricedVerdict {
  street: Plo6LinePricedStreet;
  equity: number;
  /** Equity times the turn realization. */
  realized: number;
  se: number;
  band: number;
  price: number;
  paid: number;
  allInCall: boolean;
  valueShare: number;
  priorBluff: number;
  opponents: number;
  /** Equity against the top half of the bettor's value region (heads-up), else the equity. */
  raiseEquity: number;
  raiseSe: number;
  callPriced: boolean;
  foldPriced: boolean;
  raiseHolds: boolean;
}

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'] as const;
const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
const keyOf = (c: Card): string => `${c.rank}:${c.suit}`;
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** The scope: the street, or null. */
export function plo6FacingBetLinePricedScope(
  player: SeatPlayer,
  gs: HorseGameStateV2
): Plo6LinePricedStreet | null {
  try {
    if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo6') return null;
    if (omahaIsTournamentMode(gs)) return null;
    if (
      gs.variantRules?.splitLow8OrBetter ||
      (gs.boardCount ?? 1) !== 1 ||
      gs.communityCards2?.length ||
      gs.communityCards3?.length ||
      gs.bombPot === true ||
      gs.allInOrFold ||
      gs.wagersCapped === true ||
      gs.bettingStructure === 'fixed_limit'
    )
      return null;
    const street = gs.stage === 'turn' ? 'turn' : gs.stage === 'river' ? 'river' : null;
    if (street === null) return null;
    if ((gs.communityCards ?? []).length !== (street === 'turn' ? 4 : 5)) return null;
    if ((player.cards ?? []).length !== 6) return null;
    const toCall = fin(gs.toCall)
      ? gs.toCall
      : Math.max(0, (gs.currentBet || 0) - (player.bet || 0));
    return toCall > 0.005 ? street : null;
  } catch {
    return null;
  }
}

/** FNV-1a over the node, then a 32-bit stream (mulberry32). */
function seedOf(hole: Card[], board: Card[], extra: string): number {
  let h = 0x811c9dc5;
  const text = [...hole.map(keyOf).sort(), '|', ...board.map(keyOf), '|', extra].join(',');
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0 || 1;
}
function streamOf(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Estimate {
  equity: number;
  se: number;
  raiseEquity: number;
  raiseSe: number;
}

/**
 * Rank key of a holding (6 pool indices from `pool[at..at+5]`): its made-hand score from a pair table over `n` unseen
 * cards (an integer), plus a node-seeded tie key in [0, 1) (`tie`, one value per card, summed modulo 1), so a region
 * boundary that falls inside a block of equal scores cuts it at the exact share instead of taking the whole block.
 */
function holdingKey(
  table: Float64Array,
  n: number,
  pool: Int32Array,
  at: number,
  tie: Float64Array
): number {
  let u = 0;
  for (let a = 0; a < 6; a++) u += tie[pool[at + a]];
  return holdingScore(table, n, pool, at) + (u - Math.floor(u));
}

/** Score of a holding (6 pool indices from `pool[at..at+5]`) from a pair table over `n` unseen cards. */
function holdingScore(table: Float64Array, n: number, pool: Int32Array, at: number): number {
  let best = 0;
  for (let a = 0; a < 6; a++) {
    const ia = pool[at + a] * n;
    for (let b = a + 1; b < 6; b++) {
      const s = table[ia + pool[at + b]];
      if (s > best) best = s;
    }
  }
  return best;
}

/** Partial Fisher-Yates: place 6 random cards of pool[from..] at pool[at..at+5]. */
function draw6(pool: Int32Array, at: number, from: number, rnd: () => number): void {
  const n = pool.length;
  for (let k = 0; k < 6; k++) {
    const lo = Math.max(at + k, from);
    const r = lo + Math.floor(rnd() * (n - lo));
    const t = pool[at + k];
    pool[at + k] = pool[r];
    pool[r] = t;
  }
}

function meanSe(sum: number, sumSq: number, n: number): { m: number; v: number } {
  if (n <= 0) return { m: 0, v: 0 };
  const m = sum / n;
  const v = n > 1 ? Math.max(0, (sumSq - n * m * m) / (n - 1)) / n : 0.25 / n;
  return { m, v };
}

/**
 * The Horse's equity against the bettor's line range (top `valueShare` with weight 1 - `priorBluff`, the rest with
 * weight `priorBluff`) and `others` callers (each the top `callerShare`), node-seeded. Exported for tests and the
 * grade's seed-stability read (`salt`).
 */
export function plo6LinePricedEquity(
  hole: Card[],
  board: Card[],
  valueShare: number,
  priorBluff: number,
  others: number,
  salt = 0
): Estimate | null {
  if (hole.length !== 6 || (board.length !== 4 && board.length !== 5)) return null;
  const seen = new Set([...hole, ...board].map(keyOf));
  if (seen.size !== hole.length + board.length) return null;
  const unseen: Card[] = [];
  for (const r of RANKS)
    for (const s of SUITS) if (!seen.has(`${r}:${s}`)) unseen.push({ rank: r, suit: s } as Card);
  const n = unseen.length;
  const opps = 1 + Math.max(0, Math.floor(others));
  if (n < 6 * opps + (board.length === 4 ? 1 : 0)) return null;
  const river = board.length === 5;
  const V = Math.min(0.95, Math.max(0.01, valueShare));
  const B = Math.min(0.9, Math.max(0, priorBluff));
  const C = Math.min(PLO6_LINE_PRICED_CALLER_CAP, Math.max(V, PLO6_LINE_PRICED_CALLER_FACTOR * V));
  // Pair table on the current board (made-hand score that ranks the regions).
  const table = new Float64Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const s = river
        ? scoreOmahaHi([unseen[i], unseen[j]], board)
        : scoreOmahaHiPartial([unseen[i], unseen[j]], board);
      table[i * n + j] = s;
      table[j * n + i] = s;
    }
  const rnd = streamOf(seedOf(hole, board, `${V.toFixed(4)}|${B.toFixed(4)}|${opps}|${salt}`));
  const pool = new Int32Array(n);
  for (let i = 0; i < n; i++) pool[i] = i;
  const tie = new Float64Array(n);
  for (let i = 0; i < n; i++) tie[i] = rnd();
  // Region thresholds from a uniform sample of single holdings.
  const T =
    river && opps === 1 ? PLO6_LINE_PRICED_REGION_SAMPLES : PLO6_LINE_PRICED_REGION_SAMPLES / 2;
  const scores = new Float64Array(T);
  const keys = new Float64Array(T);
  const hold = new Int32Array(T * 6);
  for (let t = 0; t < T; t++) {
    draw6(pool, 0, 0, rnd);
    keys[t] = holdingKey(table, n, pool, 0, tie);
    scores[t] = Math.floor(keys[t]);
    for (let k = 0; k < 6; k++) hold[t * 6 + k] = pool[k];
  }
  const sorted = Float64Array.from(keys).sort().reverse();
  const at = (share: number): number =>
    sorted[Math.min(T - 1, Math.max(0, Math.ceil(share * T) - 1))];
  const thrV = at(V);
  // Threshold sensitivity: the value region one sampling standard deviation of its share wider and narrower.
  const dV = Math.sqrt((V * (1 - V)) / T);
  const thrLo = at(Math.min(0.99, V + dV));
  const thrHi = at(Math.max(0.5 / T, V - dV));
  const thrHalf = at(V / 2);
  const thrC = at(C);
  const hero = river ? scoreOmahaHi(hole, board) : 0;
  // Heads-up river: the threshold sample itself is uniform within each region.
  if (river && opps === 1) {
    let sv = 0,
      qv = 0,
      nv = 0,
      sr = 0,
      qr = 0,
      nr = 0,
      sh = 0,
      qh = 0,
      nh = 0;
    let sLo = 0,
      nLo = 0,
      sHi = 0,
      nHi = 0;
    for (let t = 0; t < T; t++) {
      const s = scores[t];
      const x = hero > s ? 1 : hero === s ? 0.5 : 0;
      if (keys[t] >= thrLo) {
        sLo += x;
        nLo++;
      }
      if (keys[t] >= thrHi) {
        sHi += x;
        nHi++;
      }
      if (keys[t] >= thrV) {
        sv += x;
        qv += x * x;
        nv++;
        if (keys[t] >= thrHalf) {
          sh += x;
          qh += x * x;
          nh++;
        }
      } else {
        sr += x;
        qr += x * x;
        nr++;
      }
    }
    if (nv === 0) return null;
    const v = meanSe(sv, qv, nv);
    const r = nr > 0 ? meanSe(sr, qr, nr) : { m: 1, v: 0 };
    const h = nh > 0 ? meanSe(sh, qh, nh) : v;
    const equity = (1 - B) * v.m + B * r.m;
    const sens = nLo > 0 && nHi > 0 ? ((1 - B) * Math.abs(sHi / nHi - sLo / nLo)) / 2 : 0;
    return {
      equity,
      se: Math.sqrt((1 - B) ** 2 * v.v + B ** 2 * r.v + sens * sens),
      raiseEquity: h.m,
      raiseSe: Math.sqrt(h.v),
    };
  }
  // Otherwise: per sample, a bettor holding from the stratum (taken from the uniform sample), the callers drawn by
  // rejection into their region from the cards left, and on the turn one river card from the cards left.
  const valueIdx: number[] = [];
  const restIdx: number[] = [];
  for (let t = 0; t < T; t++) {
    if (keys[t] >= thrLo) valueIdx.push(t);
    if (keys[t] < thrV) restIdx.push(t);
  }
  if (valueIdx.length === 0) return null;
  const perOpp = river ? 1 : opps;
  const nV = river
    ? PLO6_LINE_PRICED_RIVER_MW_SAMPLES
    : Math.max(60, Math.floor(PLO6_LINE_PRICED_TURN_VALUE_SAMPLES / perOpp));
  const nR = river
    ? Math.floor(PLO6_LINE_PRICED_RIVER_MW_SAMPLES / 3)
    : Math.max(30, Math.floor(PLO6_LINE_PRICED_TURN_REST_SAMPLES / perOpp));
  const heroRiver = new Map<number, number>();
  const used = new Uint8Array(n);
  const run = (
    idx: number[],
    count: number,
    topHalf: boolean
  ): {
    s: number;
    q: number;
    k: number;
    hs: number;
    hq: number;
    hk: number;
    lo: number;
    hi: number;
    nhi: number;
  } | null => {
    let s = 0,
      q = 0,
      k = 0,
      hs = 0,
      hq = 0,
      hk = 0,
      lo = 0,
      hi = 0,
      nhi = 0;
    if (idx.length === 0) return null;
    for (let c = 0; c < count; c++) {
      const t = idx[Math.floor(rnd() * idx.length)];
      used.fill(0);
      const bet: number[] = [];
      for (let j = 0; j < 6; j++) {
        bet.push(hold[t * 6 + j]);
        used[hold[t * 6 + j]] = 1;
      }
      // free cards to the front of the pool
      let free = 0;
      for (let i = 0; i < n; i++) if (!used[i]) pool[free++] = i;
      for (let i = 0; i < n; i++) if (used[i]) pool[free++] = i;
      const freeEnd = n - 6;
      const callers: number[][] = [];
      let start = 0;
      let ok = true;
      for (let o = 1; o < opps; o++) {
        let tries = 0;
        for (;;) {
          // draw 6 from pool[start .. freeEnd)
          for (let k2 = 0; k2 < 6; k2++) {
            const r = start + k2 + Math.floor(rnd() * (freeEnd - start - k2));
            const tmp = pool[start + k2];
            pool[start + k2] = pool[r];
            pool[r] = tmp;
          }
          if (holdingKey(table, n, pool, start, tie) >= thrC) break;
          if (++tries > 400) {
            ok = false;
            break;
          }
        }
        if (!ok) break;
        callers.push(Array.from(pool.subarray(start, start + 6)));
        start += 6;
      }
      if (!ok) continue;
      let full = board;
      let heroScore = hero;
      if (!river) {
        const r = start + Math.floor(rnd() * (freeEnd - start));
        const rc = pool[r];
        full = [...board, unseen[rc]];
        let hsc = heroRiver.get(rc);
        if (hsc === undefined) {
          hsc = scoreOmahaHi(hole, full);
          heroRiver.set(rc, hsc);
        }
        heroScore = hsc;
      }
      // 1 when an opponent beats the Horse, 0.5 when he ties it, 0 otherwise (pairs scored until one beats it).
      const against = (ix: number[]): number => {
        if (river) {
          const sc = holdingScore(table, n, Int32Array.from(ix), 0);
          return sc > heroScore ? 1 : sc === heroScore ? 0.5 : 0;
        }
        let tied = false;
        for (let a = 0; a < 6; a++)
          for (let b = a + 1; b < 6; b++) {
            const sc = scoreOmahaHi([unseen[ix[a]], unseen[ix[b]]], full);
            if (sc > heroScore) return 1;
            if (sc === heroScore) tied = true;
          }
        return tied ? 0.5 : 0;
      };
      let ties = 0;
      let beaten = false;
      for (const ix of [bet, ...callers]) {
        const r = against(ix);
        if (r === 1) {
          beaten = true;
          break;
        }
        if (r === 0.5) ties++;
      }
      const x = beaten ? 0 : 1 / (1 + ties);
      lo += x;
      if (keys[t] < thrV) continue;
      s += x;
      q += x * x;
      k++;
      if (keys[t] >= thrHi) {
        hi += x;
        nhi++;
      }
      if (topHalf && keys[t] >= thrHalf) {
        hs += x;
        hq += x * x;
        hk++;
      }
    }
    return { s, q, k, hs, hq, hk, lo, hi, nhi };
  };
  const rv = run(valueIdx, Math.round(nV * (1 + dV / V)), true);
  if (!rv || rv.k === 0) return null;
  const rr = restIdx.length > 0 ? run(restIdx, nR, false) : null;
  const v = meanSe(rv.s, rv.q, rv.k);
  const r = rr && rr.k > 0 ? meanSe(rr.s, rr.q, rr.k) : { m: v.m, v: 0 };
  const h = rv.hk > 0 ? meanSe(rv.hs, rv.hq, rv.hk) : v;
  const equity = (1 - B) * v.m + B * r.m;
  // the draws over the wider region (lo) against those inside the narrower one (hi)
  const drawn = Math.round(nV * (1 + dV / V));
  const sens =
    rv.nhi > 0 && drawn > 0 ? ((1 - B) * Math.abs(rv.hi / rv.nhi - rv.lo / drawn)) / 2 : 0;
  const seAll = Math.sqrt((1 - B) ** 2 * v.v + B ** 2 * r.v + sens * sens);
  return {
    equity,
    se: seAll,
    raiseEquity: opps === 1 ? h.m : equity,
    raiseSe: opps === 1 ? Math.sqrt(h.v) : seAll,
  };
}

/** The verdict at this node, or null outside the scope. `inPosition` only moves the turn realization. */
export function plo6FacingBetLinePriced(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  inPosition: boolean,
  salt = 0
): Plo6LinePricedVerdict | null {
  try {
    const street = plo6FacingBetLinePricedScope(player, gs);
    if (street === null) return null;
    const spot = plo6V2Spot(player, gs);
    if (!spot || spot.street !== street) return null;
    const others = spot.callers + spot.allIns + spot.behind;
    const est = plo6LinePricedEquity(
      player.cards ?? [],
      gs.communityCards ?? [],
      spot.valueShare,
      spot.priorBluff,
      others,
      salt
    );
    if (!est) return null;
    const price = spot.paid / (spot.winnable + spot.paid);
    if (!fin(price) || !(price > 0) || !(price < 1)) return null;
    const realization =
      street === 'turn' && !inPosition && !spot.allIn ? PLO6_LINE_PRICED_TURN_OOP_REALIZATION : 1;
    const realized = est.equity * realization;
    const band = Math.max(PLO6_LINE_PRICED_MIN_BAND, 2 * est.se);
    const raiseBand = Math.max(PLO6_LINE_PRICED_MIN_BAND, 2 * est.raiseSe);
    const callPriced = realized - price > band;
    const foldPriced = price - realized > band;
    const raiseHolds = !foldPriced && !(est.raiseEquity * realization + raiseBand < 0.5);
    return {
      street,
      equity: est.equity,
      realized,
      se: est.se,
      band,
      price,
      paid: spot.paid,
      allInCall: spot.allIn,
      valueShare: spot.valueShare,
      priorBluff: spot.priorBluff,
      opponents: 1 + others,
      raiseEquity: est.raiseEquity,
      raiseSe: est.raiseSe,
      callPriced,
      foldPriced,
      raiseHolds,
    };
  } catch {
    return null;
  }
}

/**
 * Receipt validator seam (request-pure): may the rule have turned `before` into `after` here? A call only for the
 * exact chips of the call; either position is tried (a superset of what the rule can do).
 */
export function plo6FacingBetLinePricedAdmits(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  before: string,
  after: string,
  amount: number | null | undefined
): boolean {
  if (!['fold', 'call', 'raise', 'all_in'].includes(before)) return false;
  for (const ip of [false, true]) {
    const v = plo6FacingBetLinePriced(player, gs, ip);
    if (!v) return false;
    if (after === 'fold' && v.foldPriced) return true;
    if (after === 'call' && !v.foldPriced && fin(amount) && Math.abs(amount - v.paid) <= 0.011) {
      if (before === 'fold' && v.callPriced) return true;
      if (before !== 'fold' && before !== 'call' && !v.raiseHolds) return true;
    }
  }
  return false;
}
