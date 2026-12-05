/**
 * THE THIN VALUE BET IS PRICED ON PEOPLE'S CONTINUING RANGE (PLO-OWNER lead-12 worker VALUE2, 2026-12-01; option
 * omahaThinValueBetIsPricedOnContinuingRange, default OFF, read `=== true`, scopable per game with
 * horse.omahaGameScope).
 *
 * WHY. The V7 thin-value site of HorseLogic.decidePostflop rolled `fastRandom() < thinFreq` (0.65 off the river) to
 * decide bet or check with a made hand above the value bar, and rolled the size inside a band. Measured on a
 * memory-ON replay of 17,489 people-present Horse nodes (Nov 24 - Dec 1, lead-12 VALUE, l12-value/out/v7-table.md),
 * the rolled PLO5 flop bet lost to the check by -33.35 +/- 14.67 bb (-0.67 +/- 0.23 pot, n 242/94, inverse-propensity
 * weighted by the roll). People raise a Horse's PLO5 flop first wager 14.2% of the time, about half with very strong
 * hands, and the small size carried the weak half of the range (13.4% strong vs 35.9% at half pot).
 *
 * WHAT IT DOES. PLO4/PLO5 cash in the priced scope (table and Lightning, one board, high only, no bomb pot), heads-up,
 * the flop or the turn, nothing to call, where the V7 thin-value roll would be drawn: no roll. Each legal size and the
 * check are priced and the best is played; a bet is played only when its edge over the check is larger than the
 * measurement error of the cells it reads (the check otherwise). It may turn the rolled bet into a check, the rolled
 * check into a bet, or change the size. It never makes a raise (nothing is faced at the site).
 *
 *   EV(check)  = R_x e_all P
 *   EV(bet B)  = f R_f P + c (R_c e_c (P + 2B) - B) + r (R_r e_r (P + 2B) - B)
 *     f / c / r  his fold / call / raise share to a first wager of B's size band on this street: his own public
 *                record (decision HUD `${f|t}.fBet.${band}`, `${f|t}.rBet.${band}`) shrunk by its n toward PEOPLE's
 *                measured answers to a Horse's heads-up first wager (game x street x board high card x band,
 *                HorseOmahaThinValueContinuingRange.data.ts, people only, fitted Oct 27 - Nov 24) shrunk by their n
 *                toward the parent cell and the equilibrium anchor (fold = B / (P + B), raise share
 *                HUD_ANCHOR_RAISE_SHARE of what continues);
 *     e_c / e_r  the Horse's equity against the holdings that CONTINUE: a card-seeded pool of holdings of the unseen
 *                cards ranked by their own showdown strength over sampled runouts (draws count: a holding's strength
 *                is its average rank among the pool on the completed boards); the raise range is the strongest r,
 *                the call range the next c, the folds the weakest f; e_all the equity against the whole pool;
 *     R_x / R_f / R_c / R_r  each line's REALIZATION measured on people (the same fit window: realised chips after
 *                rake from the decision on, the Horse's own cards, over the price's equity share on that line; the
 *                raised line carries the Horse's own answers to the raise) per game x street (x position for the
 *                check and the call), shrunk by n toward the street's realization factor
 *                (GtoFacingDefenseV32.realizationFactor) for the check and the call, 1 for the fold and the raise.
 * A bet is the pick only when its edge over the check exceeds the error carried from every cell it reads (answer
 * shares, realization factors, the pool's sampling error).
 * Pure: no telemetry, no state, no draw from the brain's random stream (the sample's seed is the cards). Identity
 * never enters; no hand class, no fixed size, no frequency.
 */
import type { Card, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  OMAHA_FAST_PAIR_STRIDE,
  omahaFastCard,
  omahaFastBestPre,
  omahaFastPairsInto,
  omahaFastTriplesPre,
} from './HorseOmahaFastScore.js';
import { HUD_ANCHOR_RAISE_SHARE, anchorFold } from './HorseEquilibriumAnchor.js';
import { realizationFactor } from './GtoFacingDefenseV32.js';
import {
  OMAHA_THIN_VALUE_PEOPLE,
  OMAHA_THIN_VALUE_FIT,
  OMAHA_THIN_VALUE_REALIZATION,
} from './HorseOmahaThinValueContinuingRange.data.js';

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Holdings in the pool and completed boards sampled (one sample serves every size). */
export const OMAHA_THIN_VALUE_POOL = 160;
export const OMAHA_THIN_VALUE_RUNOUTS = 16;
/** Pseudo-answers of the parent cell behind a people cell, and of the anchor behind the parent. */
export const OMAHA_THIN_VALUE_K = 20;

function stream(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface OmahaThinValuePool {
  /** the Horse's equity against each holding, strongest holding first */
  eq: number[];
  /** the Horse's equity against the whole pool */
  eqAll: number;
  matchups: number;
}

/**
 * The pool: OMAHA_THIN_VALUE_POOL holdings of the unseen cards, each holding's strength = its mean rank share among
 * the pool over OMAHA_THIN_VALUE_RUNOUTS completed boards, and the Horse's equity against each. Null outside 4/5-card
 * Omaha on a 3- or 4-card board.
 */
export function omahaThinValuePool(
  hole: readonly Card[],
  board: readonly Card[],
  dead: readonly Card[]
): OmahaThinValuePool | null {
  const n = hole.length;
  if ((n !== 4 && n !== 5) || (board.length !== 3 && board.length !== 4)) return null;
  const h = hole.map(omahaFastCard);
  const b = board.map(omahaFastCard);
  const d = (dead ?? []).map(omahaFastCard).filter((x) => x >= 0);
  if (h.some((x) => x < 0) || b.some((x) => x < 0)) return null;
  const used = new Set([...h, ...b, ...d]);
  if (new Set([...h, ...b]).size < h.length + b.length) return null;
  const unseen: number[] = [];
  for (let r = 2; r <= 14; r++)
    for (let s = 0; s < 4; s++) if (!used.has(r * 4 + s)) unseen.push(r * 4 + s);
  const m = unseen.length;
  const need = 5 - b.length;
  if (m < n + need + 2) return null;
  let seed = 0x7f4a7c15;
  for (const x of [...h].sort((p, q) => p - q)) seed = Math.imul(seed ^ x, 0x01000193);
  for (const x of [...b].sort((p, q) => p - q)) seed = Math.imul(seed ^ (x + 64), 0x01000193);
  const rnd = stream(seed >>> 0);
  const P = OMAHA_THIN_VALUE_POOL;
  const K = OMAHA_THIN_VALUE_RUNOUTS;
  const pool = new Int32Array(P * n);
  const pick = unseen.slice();
  for (let i = 0; i < P; i++) {
    for (let j = 0; j < n; j++) {
      const k = j + Math.floor(rnd() * (m - j));
      const t = pick[j];
      pick[j] = pick[k];
      pick[k] = t;
      pool[i * n + j] = pick[j];
    }
  }
  const pairsPer = (n * (n - 1)) / 2;
  const pairs = new Int32Array(P * pairsPer * OMAHA_FAST_PAIR_STRIDE);
  for (let i = 0; i < P; i++)
    omahaFastPairsInto(pool, i * n, n, pairs, i * pairsPer * OMAHA_FAST_PAIR_STRIDE);
  const heroPairs = new Int32Array(pairsPer * OMAHA_FAST_PAIR_STRIDE);
  omahaFastPairsInto(h, 0, n, heroPairs, 0);
  const strength = new Float64Array(P);
  const seen = new Float64Array(P);
  const won = new Float64Array(P);
  const score = new Float64Array(P);
  const ok = new Uint8Array(P);
  const board5 = [b[0], b[1], b[2], b[3] ?? 0, 0];
  for (let k = 0; k < K; k++) {
    // a completed board from the unseen cards
    const run: number[] = [];
    for (let guard = 0; guard < 64 && run.length < need; guard++) {
      const c = unseen[Math.floor(rnd() * m)];
      if (!run.includes(c)) run.push(c);
    }
    if (run.length < need) continue;
    for (let j = 0; j < need; j++) board5[b.length + j] = run[j];
    const T5 = omahaFastTriplesPre(board5);
    const me = omahaFastBestPre(heroPairs, 0, pairsPer, T5);
    let valid = 0;
    for (let i = 0; i < P; i++) {
      let clash = false;
      for (let j = 0; j < n && !clash; j++) clash = run.includes(pool[i * n + j]);
      ok[i] = clash ? 0 : 1;
      if (clash) continue;
      valid++;
      score[i] = omahaFastBestPre(pairs, i * pairsPer * OMAHA_FAST_PAIR_STRIDE, pairsPer, T5);
      won[i] += me > score[i] ? 1 : me === score[i] ? 0.5 : 0;
      seen[i] += 1;
    }
    if (valid < 2) continue;
    // each valid holding's share of the valid pool it beats on this board (ties half)
    const sorted: number[] = [];
    for (let i = 0; i < P; i++) if (ok[i]) sorted.push(score[i]);
    sorted.sort((x, y) => x - y);
    for (let i = 0; i < P; i++) {
      if (!ok[i]) continue;
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] < score[i]) lo = mid + 1;
        else hi = mid;
      }
      let up = lo;
      while (up < sorted.length && sorted[up] === score[i]) up++;
      strength[i] += (lo + (up - lo - 1) / 2) / Math.max(1, sorted.length - 1);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < P; i++) if (seen[i] > 0) idx.push(i);
  if (idx.length < P / 2) return null;
  idx.sort((x, y) => strength[y] / seen[y] - strength[x] / seen[x] || x - y);
  const eq = idx.map((i) => won[i] / seen[i]);
  let all = 0;
  let matchups = 0;
  for (const i of idx) {
    all += won[i] / seen[i];
    matchups += seen[i];
  }
  return { eq, eqAll: all / idx.length, matchups };
}

/** People's answer shares to a first wager of one band, with their error. */
export interface OmahaThinValueResponse {
  fold: number;
  raise: number;
  /** standard errors of the two shares */
  foldSe: number;
  raiseSe: number;
  /** answers behind the cell, his own and people's */
  nOwn: number;
  nPeople: number;
}

export type OmahaThinValueBand = 's' | 'm' | 'l' | 'o';
/** OpponentHudProfile.hudBand: s < 0.4, m < 0.75, l <= 1.1, o above. */
export function omahaThinValueBand(frac: number): OmahaThinValueBand {
  return frac < 0.4 ? 's' : frac < 0.75 ? 'm' : frac <= 1.1 ? 'l' : 'o';
}
export type OmahaThinValueBoard = 'low' | 'mid' | 'high';
/** The board's high card: low <= 9, mid T-J, high Q+. */
export function omahaThinValueBoardOf(board: readonly Card[]): OmahaThinValueBoard {
  let top = 0;
  for (const c of board) top = Math.max(top, omahaFastCard(c) >> 2);
  return top <= 9 ? 'low' : top <= 11 ? 'mid' : 'high';
}

/**
 * People's measured answer to a Horse's heads-up first wager in this cell, shrunk cell -> parent (game x street x
 * band) -> equilibrium anchor, each by OMAHA_THIN_VALUE_K pseudo-answers. `frac` the wager over the pot.
 */
export function omahaThinValuePeopleResponse(
  game: string,
  street: 'flop' | 'turn',
  board: OmahaThinValueBoard,
  frac: number
): { fold: number; raise: number; n: number; foldSe: number; raiseSe: number } {
  const band = omahaThinValueBand(frac);
  const aF = anchorFold(frac, 1);
  const aR = (1 - aF) * HUD_ANCHOR_RAISE_SHARE;
  const K = OMAHA_THIN_VALUE_K;
  const parent = OMAHA_THIN_VALUE_PEOPLE[`${game}|${street}|*|${band}`] ?? [0, 0, 0];
  const pn = parent[0] + parent[1] + parent[2];
  const pF = (parent[0] + K * aF) / (pn + K);
  const pR = (parent[2] + K * aR) / (pn + K);
  const cell = OMAHA_THIN_VALUE_PEOPLE[`${game}|${street}|${board}|${band}`] ?? [0, 0, 0];
  const cn = cell[0] + cell[1] + cell[2];
  const fold = (cell[0] + K * pF) / (cn + K);
  const raise = (cell[2] + K * pR) / (cn + K);
  const nEff = cn + K;
  return {
    fold,
    raise,
    n: cn,
    foldSe: Math.sqrt((fold * (1 - fold)) / nEff),
    raiseSe: Math.sqrt((raise * (1 - raise)) / nEff),
  };
}

export interface OmahaThinValueRow {
  /** 0 = the check */
  frac: number;
  wager: number;
  ev: number;
  err: number;
  fold?: number;
  raise?: number;
  eqCall?: number;
  eqRaise?: number;
}
export interface OmahaThinValueVerdict {
  pick: OmahaThinValueRow;
  rows: OmahaThinValueRow[];
  eqAll: number;
}

/** One line's realization factor and its error. */
export interface OmahaThinValueR {
  R: number;
  se: number;
}
export interface OmahaThinValueRealization {
  /** the check */
  x: OmahaThinValueR;
  /** the bet folded to */
  f: OmahaThinValueR;
  /** the bet called */
  c: OmahaThinValueR;
  /** the bet raised */
  r: OmahaThinValueR;
}
/** Pseudo-nodes of the anchor behind a measured realization factor. */
export const OMAHA_THIN_VALUE_REALIZATION_K = 50;

/**
 * The realization factors of the four lines for this game, street and position: people-measured
 * (OMAHA_THIN_VALUE_REALIZATION) shrunk by n toward the anchor (OMAHA_THIN_VALUE_REALIZATION_K pseudo-nodes): the
 * street's realization factor for the check and the called bet, the full pot for the fold, the full equity share
 * for the raised bet.
 */
export function omahaThinValueRealization(
  game: string,
  street: 'flop' | 'turn',
  inPosition: boolean
): OmahaThinValueRealization {
  const pos = inPosition ? 'ip' : 'oop';
  const anchorR = realizationFactor({ street, inPosition });
  const K = OMAHA_THIN_VALUE_REALIZATION_K;
  const one = (key: string, anchor: number): OmahaThinValueR => {
    const m = OMAHA_THIN_VALUE_REALIZATION[key];
    if (!m) return { R: anchor, se: 0.25 };
    const [n, r, se] = m;
    const w = n / (n + K);
    return { R: w * r + (1 - w) * anchor, se: w * se + (1 - w) * 0.25 };
  };
  return {
    x: one(`x|${game}|${street}|${pos}|*`, anchorR),
    f: one(`f|${game}|${street}|*|*`, 1),
    c: one(`c|${game}|${street}|${pos}|*`, anchorR),
    r: one(`r|${game}|${street}|*|*`, 1),
  };
}

function betEv(
  pool: OmahaThinValuePool,
  P: number,
  B: number,
  stack: number,
  f0: number,
  r0: number,
  R: OmahaThinValueRealization
): { ev: number; eqCall: number; eqRaise: number; fold: number; raise: number; call: number } {
  const allIn = B >= stack - 0.005;
  const f = clamp(f0, 0, 1);
  const r = allIn ? 0 : clamp(r0, 0, 1 - f);
  const c = Math.max(0, 1 - f - r);
  const N = pool.eq.length;
  // strongest r raise, next c call (cumulative shares over the ranked pool, fractional holdings split)
  const meanOver = (from: number, to: number): number => {
    const a = from * N;
    const z = to * N;
    if (!(z > a)) return NaN;
    let s = 0;
    let w = 0;
    for (let i = Math.floor(a); i < Math.min(N, Math.ceil(z)); i++) {
      const part = Math.min(i + 1, z) - Math.max(i, a);
      if (part <= 0) continue;
      s += part * pool.eq[i];
      w += part;
    }
    return w > 0 ? s / w : NaN;
  };
  const eqRaise = r > 0 ? meanOver(0, r) : NaN;
  const eqCall = c > 0 ? meanOver(r, r + c) : NaN;
  let ev = f * R.f.R * P;
  if (c > 0 && fin(eqCall)) ev += c * (R.c.R * eqCall * (P + 2 * B) - B);
  if (r > 0 && fin(eqRaise)) ev += r * (R.r.R * eqRaise * (P + 2 * B) - B);
  return { ev, eqCall, eqRaise, fold: f, raise: r, call: c };
}

/**
 * The price. `sizes` the legal wager fractions of the pot; `respond(frac)` his answer shares to that wager (his own
 * record -> people -> anchor); `stack` the most either side can put in; `R` the lines' measured realization. A bet is
 * the pick only when its edge over the check exceeds the error of the cells it reads (the answer shares', the
 * realization factors' and the pool's sampling error carried through the price); otherwise the check.
 */
export function omahaThinValuePrice(
  pool: OmahaThinValuePool,
  spot: { pot: number; stack: number; sizes: readonly number[] },
  respond: (frac: number) => OmahaThinValueResponse,
  R: OmahaThinValueRealization
): OmahaThinValueVerdict | null {
  const P = spot.pot;
  if (!(P > 0) || !(spot.stack > 0) || !pool.eq.length) return null;
  const check: OmahaThinValueRow = { frac: 0, wager: 0, ev: R.x.R * pool.eqAll * P, err: 0 };
  const rows: OmahaThinValueRow[] = [check];
  const sampleSe = Math.sqrt(
    Math.max(pool.eqAll * (1 - pool.eqAll), 0.01) / Math.max(1, pool.matchups)
  );
  for (const frac of spot.sizes) {
    if (!(frac > 0)) continue;
    const B = Math.min(frac * P, spot.stack);
    const a = respond(B / P);
    const base = betEv(pool, P, B, spot.stack, a.fold, a.raise, R);
    const dF = betEv(pool, P, B, spot.stack, a.fold + a.foldSe, a.raise, R).ev - base.ev;
    const dR = betEv(pool, P, B, spot.stack, a.fold, a.raise + a.raiseSe, R).ev - base.ev;
    const eC = fin(base.eqCall) ? base.eqCall : 0;
    const eR = fin(base.eqRaise) ? base.eqRaise : 0;
    const err = Math.sqrt(
      dF * dF +
        dR * dR +
        (sampleSe * (P + 2 * B)) ** 2 +
        (pool.eqAll * P * R.x.se) ** 2 +
        (base.fold * P * R.f.se) ** 2 +
        (base.call * eC * (P + 2 * B) * R.c.se) ** 2 +
        (base.raise * eR * (P + 2 * B) * R.r.se) ** 2
    );
    rows.push({
      frac: B / P,
      wager: B,
      ev: base.ev,
      err,
      fold: base.fold,
      raise: base.raise,
      eqCall: base.eqCall,
      eqRaise: base.eqRaise,
    });
  }
  let pick = check;
  for (const row of rows) {
    if (row.frac === 0) continue;
    if (row.ev - check.ev > row.err && row.ev > pick.ev) pick = row;
  }
  return { pick, rows, eqAll: pool.eqAll };
}

/** The fit the people cells came from (documentation and the law's provenance check). */
export const OMAHA_THIN_VALUE_PEOPLE_FIT = OMAHA_THIN_VALUE_FIT;

/** The legal wager fractions priced (pot limit: up to the pot). */
export const OMAHA_THIN_VALUE_SIZES: readonly number[] = Object.freeze([0.33, 0.5, 0.75, 1]);

/**
 * The decision's price: the pool from the Horse's own cards and the board, his answer shares per size (his own public
 * record from the decision HUD, shrunk by its n toward people's cell), the lines' realization, the check and every
 * legal size. Null when the spot cannot be priced (the roll then stands).
 */
/**
 * His own answer record for one HUD key (game, key, prior) -> the shrunk rate p with its sample n and prior weight k.
 * The module never imports the opponent HUD: the caller injects the read (TheLifetimeHudConsumerIsTheOnlyDecisionReader).
 */
export type OmahaThinValueHudRead = (
  game: 'plo4' | 'plo5',
  key: string,
  prior: number
) => { p: number | null; n: number | null; k: number | null };

export function omahaThinValueVerdictOf(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  spot: {
    street: 'flop' | 'turn';
    pot: number;
    stack: number;
    maxFrac: number;
    opponentId: string;
    inPosition: boolean;
    /** his own answer record, injected by the caller (HorseLogic reads the decision HUD); null = people and anchor only */
    readHud: OmahaThinValueHudRead | null;
  }
): OmahaThinValueVerdict | null {
  try {
    const board = (gs.communityCards ?? []).slice(0, spot.street === 'flop' ? 3 : 4);
    const pool = omahaThinValuePool(player.cards ?? [], board, player.knownDeadCards ?? []);
    if (!pool) return null;
    const game = String(gs.gameVariant ?? '').toLowerCase();
    if (game !== 'plo4' && game !== 'plo5') return null;
    const bd = omahaThinValueBoardOf(board);
    const st = spot.street === 'flop' ? 'f' : 't';
    const respond = (frac: number): OmahaThinValueResponse => {
      const pe = omahaThinValuePeopleResponse(game, spot.street, bd, frac);
      if (!spot.readHud)
        return {
          fold: pe.fold,
          raise: pe.raise,
          foldSe: pe.foldSe,
          raiseSe: pe.raiseSe,
          nOwn: 0,
          nPeople: pe.n,
        };
      const band = omahaThinValueBand(frac);
      const own = (stat: string, prior: number, priorSe: number) => {
        const r = spot.readHud!(game, `${st}.${stat}.${band}`, prior);
        const n = fin(r.n) ? r.n : 0;
        const k = fin(r.k) ? r.k : 0;
        const p = fin(r.p) ? clamp(r.p, 0, 1) : prior;
        const w = n + k > 0 ? k / (n + k) : 1;
        const se0 = n + k > 0 ? Math.sqrt((p * (1 - p)) / (n + k)) : 0;
        return { p, n, se: Math.sqrt(se0 * se0 + (w * priorSe) ** 2) };
      };
      const f = own('fBet', pe.fold, pe.foldSe);
      const r = own('rBet', pe.raise, pe.raiseSe);
      return { fold: f.p, raise: r.p, foldSe: f.se, raiseSe: r.se, nOwn: f.n, nPeople: pe.n };
    };
    const sizes = OMAHA_THIN_VALUE_SIZES.filter((x) => x <= spot.maxFrac + 1e-9);
    return omahaThinValuePrice(
      pool,
      { pot: spot.pot, stack: spot.stack, sizes },
      respond,
      omahaThinValueRealization(game, spot.street, spot.inPosition)
    );
  } catch {
    return null;
  }
}
