/**
 * A HEADS-UP NO-LIMIT HOLD'EM CASH FACING BET OR RAISE ON THE TURN OR RIVER, PRICED ON THE BETTOR'S OWN EVIDENCE AND,
 * ON THE TURN, WITH THE RIVER PLAYED TO A PLAN (holdemFacingBetIsPlannedOnOwnEvidence, default OFF; PLO lead-16 worker
 * holdem-honest-v2, 2026-12-08). The successor of holdemFacingBetIsTwoSidedAndRecencyPriced.
 *
 * WHY. Graded 2026-12-08 (burls-grade, PR #12972) the two-sided read passed every value bar but on real people it mostly
 * CALLED more on the turn (20 of 26 turn changes fold -> call), the opposite of what honest bettors need, for two
 * reasons this module removes at the source:
 *  (a) its turn call was priced as a SHOWDOWN: the Horse's equity over every river card against his turn range, as if
 *      the hand checked down. A bluff-catcher that must still face an honest bettor's river barrel was credited with
 *      the whole pot on every river where it is ahead. The only correction (a deep-stack realization haircut) lived
 *      inside another option's switch (holdemCashAdaptationParityIsPriced), so with that switch off the call was priced
 *      on raw showdown equity.
 *  (b) it acted on every bettor, unread ones included, from people's population cell: a near-population rule.
 *
 * WHAT. The same evidence order as before (people's cell -> his lifetime/7d HUD honesty/value shift -> his own shown
 * record of the cell against K_own pseudo-bets), and then:
 *  1. OWN EVIDENCE GATE: nothing changes unless the bettor has a shown record in the cell or a HUD signal of his own
 *     (holdemHudAdjustedPeopleShares moved people's prior). An unread bettor keeps today's live decision exactly.
 *  2. DIRECTION: his evidence moves his not-top (non-value) share q away from people's q0; a call can become a fold only
 *     when q < q0 and a fold a call only when q > q0. The change always goes the way HIS evidence points.
 *  3. TURN: the call priced with the river played to a plan, the method of HorseHoldemTurnRiverPlan (his turn range by
 *     turn region weighted by his shares; his river barrel by Bayes from his river shares after his own turn wager; the
 *     Horse's river calls by the river price), computed here by rank/suit classes (holdemTurnPlanCells): equal to the
 *     reference plan (holdemTurnRiverPlanTurnPrice's central value) within floating-point summation order.
 *     RIVER: the exact region wins against his river (or raise) shares (holdemFacingBetPrice).
 *  4. TWO-WAY WITH HONEST UNCERTAINTY: change only when P(the alternative is better) >= 0.75: the value with his not-top
 *     share moved 0.6745 standard errors against the change must still favour it. The error's bets are the between-
 *     bettor prior strength (discounted by people's own cell) plus his shown bets: a HUD signal moves the mean, never
 *     narrows the error.
 *
 * The same function for every opponent: nothing is keyed on an account, a name or a person/Horse flag. Public actions,
 * shown cards and the Horse's own cards only. Pure; draws nothing from fastRandom.
 */
import type { Card } from '../types.js';
import {
  holdemCardId,
  packHoldemBoardBits,
  scoreHoldemPlus2Ids,
  type HoldemBoardBits,
} from './HorseEval.js';
import {
  HOLDEM_FACING_BET_REGION_FROM,
  HOLDEM_FACING_BET_TOP_REGIONS,
  holdemFacingBetPrice,
  type HoldemFacingBetPrice,
  type HoldemFacingBetRegions,
  type HoldemFacingBetShares,
} from './HorseHoldemFacingBetPeoplePrior.js';
import {
  holdemTurnRiverPlanBarrelChance,
  type HoldemTurnRiverPlanSpot,
  type HoldemTurnRiverPlanValue,
} from './HorseHoldemTurnRiverPlan.js';
import {
  holdemHudAdjustedPeopleShares,
  type HoldemFacingWagerHudInput,
} from './HorseHoldemFacingBetTwoSided.js';

const R = HOLDEM_FACING_BET_REGION_FROM.length;
const TOP = HOLDEM_FACING_BET_TOP_REGIONS;
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const zeros = (): number[] => new Array<number>(R).fill(0);

/** The normal quantile of 0.75: a change is made only when P(the alternative is better) >= 0.75. */
export const HOLDEM_OWN_EVIDENCE_Z = 0.6744897501960817;

function notTopOf(share: readonly number[]): number {
  let top = 0;
  for (let i = 0; i < TOP; i++) top += share[i] as number;
  return Math.min(1, Math.max(0, 1 - top));
}
function total(c: readonly number[] | null | undefined): number {
  if (!c) return 0;
  let n = 0;
  for (let i = 0; i < R; i++) n += fin(c[i]) && (c[i] as number) > 0 ? (c[i] as number) : 0;
  return n;
}

export interface HoldemOwnEvidenceShares extends HoldemFacingBetShares {
  /** his shown bets in the cell (0: none) */
  shown: number;
  /** his not-top share, and people's (the prior without any evidence of his) */
  q: number;
  q0: number;
  /** his HUD moved people's prior */
  hudShift: boolean;
  /** he has evidence of his own (a shown record in the cell or a HUD shift) */
  evidence: boolean;
}

/**
 * His shares for this bet: people's cell -> his HUD shift -> his own shown record against `kOwn` pseudo-bets. The error's
 * bets: kOwn x people.n / (kOwn + people.n) (the prior cannot stand for more than people's cell knows) plus his shown
 * bets; a HUD signal adds none.
 */
export function holdemOwnEvidenceShares(
  people: HoldemFacingBetShares,
  kOwn: number,
  record: readonly number[] | null | undefined,
  hud: HoldemFacingWagerHudInput | null | undefined
): HoldemOwnEvidenceShares {
  const q0 = notTopOf(people.share);
  const adj = holdemHudAdjustedPeopleShares(people, hud);
  let hudShift = false;
  for (let i = 0; i < R; i++)
    if (Math.abs((adj.share[i] as number) - (people.share[i] as number)) > 1e-12) hudShift = true;
  const kEff = (kOwn * people.n) / (kOwn + people.n);
  const shown = total(record);
  let share: number[] = adj.share.slice();
  if (record && shown > 0) {
    share = zeros();
    for (let i = 0; i < R; i++) {
      const v = fin(record[i]) && (record[i] as number) > 0 ? (record[i] as number) : 0;
      share[i] = (v + kOwn * (adj.share[i] as number)) / (shown + kOwn);
    }
  }
  return {
    share,
    n: kEff + shown,
    shown,
    q: notTopOf(share),
    q0,
    hudShift,
    evidence: shown > 0 || hudShift,
  };
}

/** `share` with its not-top part moved by `z` standard errors on `n` bets (z < 0: toward his top fifth). */
export function holdemOwnEvidenceShifted(
  share: HoldemFacingBetRegions,
  n: number,
  z: number
): number[] {
  let top = 0;
  for (let i = 0; i < TOP; i++) top += share[i] as number;
  const q = 1 - top;
  const out = share.slice();
  if (!(q > 0) || !(top > 0) || !fin(z)) return out;
  const se = Math.sqrt((q * (1 - q)) / Math.max(1, n));
  const q2 = Math.min(1, Math.max(0, q + z * se));
  for (let i = 0; i < R; i++)
    out[i] = i < TOP ? ((share[i] as number) * (1 - q2)) / top : ((share[i] as number) * q2) / q;
  return out;
}

/** Which change his evidence allows for this decision: a call may become a fold (q < q0), a fold a call (q > q0). */
export function holdemOwnEvidenceDirection(
  sh: Pick<HoldemOwnEvidenceShares, 'q' | 'q0' | 'evidence'>,
  isCall: boolean
): 'fold' | 'call' | null {
  if (!sh.evidence) return null;
  if (isCall && sh.q < sh.q0) return 'fold';
  if (!isCall && sh.q > sh.q0) return 'call';
  return null;
}

/** The river verdict: the change is taken when the price clears 0.6745 of its error the change's way. */
export function holdemOwnEvidenceRiverTakes(
  price: HoldemFacingBetPrice | null,
  want: 'fold' | 'call'
): boolean {
  if (!price || !fin(price.value) || !fin(price.error)) return false;
  return want === 'call'
    ? price.value - HOLDEM_OWN_EVIDENCE_Z * price.error > 0
    : price.value + HOLDEM_OWN_EVIDENCE_Z * price.error < 0;
}

// ---------------------------------------------------------------------------------------------------------------
// THE TURN PLAN BY CLASSES. For each river card, the holdings the board and the Horse's cards leave him, grouped by
// (rank, rank, which of the two carry the suit that can make a flush on that river): every holding of a class has the
// same river score, the same turn score (so the same turn region) and the same result against the Horse. Per card the
// table keeps, for each TURN region g and RIVER region r, the holdings (m) and the Horse's wins in halves (w). The plan
// value for any turn shares is then a weighted sum of these 36 x 2 numbers per card.
// ---------------------------------------------------------------------------------------------------------------

export interface HoldemTurnPlanCells {
  /** river cards (the deck less the board and the Horse's cards) */
  cards: number;
  /** holdings per turn region (over every holding, as the reference plan counts them) */
  cnt: number[];
  /** [card][g][r] holdings. A view on a module buffer: valid until the next holdemTurnPlanCells call. */
  m: Float64Array;
  /** [card][g][r] the Horse's wins against them, in halves (a view, as m) */
  w: Float64Array;
}

function regionOfShare(p: number): number {
  for (let r = 0; r < R; r++) if (p >= (HOLDEM_FACING_BET_REGION_FROM[r] as number)) return r;
  return R - 1;
}

const RR = R * R;
const H = 1326;

/**
 * The holdings of one class: the same two ranks and the same flush flags. dom = -1 (no suit can flush on the river):
 * ranks only. A flush suit with three on the board: ranks and whether BOTH cards are of it (one cannot flush). Four or
 * more on the board: ranks and which card is of it. Every holding of a class has the same river score, the same
 * result against the Horse and (a turn flush needs a river flush) the same turn score.
 */
interface PlanVariant {
  built: boolean;
  k: number;
  slotOf: Int32Array;
  /** holdings by class and turn region (live counts: the river card's holdings are taken out while it is scored) */
  cg: Float64Array;
  tot: Float64Array;
  /** the one turn region of a class, -1 when its holdings differ (then cg is summed) */
  tr: Int8Array;
  memStart: Int32Array;
  mem: Int32Array;
  /** the classes in the order of the variant's last scored key (a permutation of 0 .. k) */
  ord: Int32Array;
  /** the class's two ranks (low * 13 + high) and how many of its cards are of the flush suit (as its flags tell) */
  pair: Int16Array;
  suited: Uint8Array;
}
const newVariant = (): PlanVariant => ({
  built: false,
  k: 0,
  slotOf: new Int32Array(H),
  cg: new Float64Array(H * R),
  tot: new Float64Array(H),
  tr: new Int8Array(H),
  memStart: new Int32Array(H + 1),
  mem: new Int32Array(H),
  ord: new Int32Array(H),
  pair: new Int16Array(H),
  suited: new Uint8Array(H),
});

/** Module buffers (one plan at a time; nothing survives a call but the views it returns). */
const B = {
  dead: new Uint8Array(64),
  ids: new Uint8Array(5),
  ha: new Uint8Array(H),
  hb: new Uint8Array(H),
  score: new Float64Array(H),
  packed: new Float64Array(H),
  turnRegion: new Uint8Array(H),
  index: new Int32Array(52 * 52).fill(-1),
  keySlot: new Int32Array(26 * 26 * 2).fill(-1),
  fill: new Int32Array(H),
  m: new Float64Array(52 * RR),
  w: new Float64Array(52 * RR),
  removed: new Int32Array(52),
  clsScore: new Float64Array(H),
  clsOrder: new Int32Array(H),
  group: new Int32Array(4),
  bits: [0, 1, 2, 3].map(() => packHoldemBoardBits([], 0)),
  /** rank-only river scores by (river rank, pair of ranks); NaN: not yet scored this call */
  ro: new Float64Array(13 * 169),
  h0: 0,
  h1: 0,
  /** variants by (dom + 1) * 2 + (full flags ? 1 : 0) */
  variants: Array.from({ length: 10 }, newVariant),
  /** the turn's classes (their turn region fields are not read) */
  turnVariant: newVariant(),
};

function planVariant(n: number, dom: number, full: boolean, target?: PlanVariant): PlanVariant {
  const v = target ?? (B.variants[(dom + 1) * 2 + (full ? 1 : 0)] as PlanVariant);
  if (v.built && !target) return v;
  const { ha, hb, turnRegion, keySlot, fill } = B;
  let k = 0;
  for (let i = 0; i < n; i++) {
    const a = ha[i] as number;
    const b = hb[i] as number;
    const fa = dom >= 0 && (a & 3) === dom ? 1 : 0;
    const fb = dom >= 0 && (b & 3) === dom ? 1 : 0;
    let ka: number;
    let kb: number;
    let extra = 0;
    if (full) {
      ka = ((a >> 2) << 1) | fa;
      kb = ((b >> 2) << 1) | fb;
    } else {
      ka = (a >> 2) << 1;
      kb = (b >> 2) << 1;
      extra = fa & fb;
    }
    const key = (ka < kb ? ka * 26 + kb : kb * 26 + ka) * 2 + extra;
    let slot = keySlot[key] as number;
    if (slot < 0) {
      slot = k++;
      keySlot[key] = slot;
      const ra = a >> 2;
      const rb = b >> 2;
      v.pair[slot] = ra < rb ? ra * 13 + rb : rb * 13 + ra;
      // merged flags: 2 when both are of the suit, else 0 (one of it is no flush with three on the board)
      v.suited[slot] = full ? fa + fb : extra * 2;
    }
    v.slotOf[i] = slot;
  }
  // CSR members, counts by turn region, the class's one turn region
  v.memStart.fill(0, 0, k + 1);
  v.cg.fill(0, 0, k * R);
  v.tot.fill(0, 0, k);
  for (let i = 0; i < n; i++) v.memStart[(v.slotOf[i] as number) + 1]! += 1;
  for (let q = 0; q < k; q++) v.memStart[q + 1]! += v.memStart[q] as number;
  for (let q = 0; q < k; q++) fill[q] = v.memStart[q] as number;
  v.tr.fill(-2, 0, k);
  for (let i = 0; i < n; i++) {
    const q = v.slotOf[i] as number;
    v.mem[fill[q]!++] = i;
    const g = turnRegion[i] as number;
    v.cg[q * R + g]! += 1;
    v.tot[q]! += 1;
    const t = v.tr[q] as number;
    v.tr[q] = t === -2 || t === g ? g : -1;
  }
  // clear the key table for the next build
  for (let i = 0; i < n; i++) {
    const a = ha[i] as number;
    const b = hb[i] as number;
    const fa = dom >= 0 && (a & 3) === dom ? 1 : 0;
    const fb = dom >= 0 && (b & 3) === dom ? 1 : 0;
    const ka = full ? ((a >> 2) << 1) | fa : (a >> 2) << 1;
    const kb = full ? ((b >> 2) << 1) | fb : (b >> 2) << 1;
    keySlot[(ka < kb ? ka * 26 + kb : kb * 26 + ka) * 2 + (full ? 0 : fa & fb)] = -1;
  }
  for (let q = 0; q < k; q++) v.ord[q] = q;
  v.k = k;
  v.built = true;
  return v;
}

/**
 * The river cards B.group[0 .. g) (one rank, the same flush suit, of it or not: they score every holding alike):
 * each class scored once with a member that holds none of the card it is scored with; the classes sorted by score.
 * Returns the number of classes scored (in B.clsOrder) and the Horse's score.
 */
function planScoreKey(v: PlanVariant, g: number, boardS: number): { nc: number; mine: number } {
  const { ha, hb, ids, clsScore, clsOrder, group, bits, ro } = B;
  for (let q = 0; q < g; q++) {
    ids[4] = group[q] as number;
    packHoldemBoardBits(ids, 5, bits[q]);
  }
  const mine = scoreHoldemPlus2Ids(bits[0] as HoldemBoardBits, B.h0, B.h1, false);
  // a class that cannot make a flush on this river scores by ranks alone: the same on every river card of this rank
  const roBase = ((group[0] as number) >> 2) * 169;
  const flushAt = 5 - boardS;
  for (let k = 0; k < v.k; k++) {
    const byRanks = boardS < 3 || (v.suited[k] as number) < flushAt;
    if (byRanks) {
      const known = ro[roBase + (v.pair[k] as number)] as number;
      if (known === known) {
        clsScore[k] = known;
        continue;
      }
    }
    let score = Infinity;
    const end = v.memStart[k + 1] as number;
    for (let q = v.memStart[k] as number; q < end && score === Infinity; q++) {
      const i = v.mem[q] as number;
      for (let gi = 0; gi < g; gi++) {
        const c = group[gi] as number;
        if (ha[i] !== c && hb[i] !== c) {
          score = scoreHoldemPlus2Ids(
            bits[gi] as HoldemBoardBits,
            ha[i] as number,
            hb[i] as number,
            false
          );
          break;
        }
      }
    }
    clsScore[k] = score;
    if (byRanks && score < Infinity) ro[roBase + (v.pair[k] as number)] = score;
  }
  // the classes in (score, class) order, sorted by insertion from the order of the variant's previous key (river
  // ranks move few classes); a class no member of which can be scored here sorts last and is left out
  const ord = v.ord;
  const kk = v.k;
  for (let a = 1; a < kk; a++) {
    const x = ord[a] as number;
    const sx = clsScore[x] as number;
    let b = a - 1;
    while (b >= 0) {
      const y = ord[b] as number;
      const sy = clsScore[y] as number;
      if (sy < sx || (sy === sx && y < x)) break;
      ord[b + 1] = y;
      b--;
    }
    ord[b + 1] = x;
  }
  let nc = 0;
  while (nc < kk && (clsScore[ord[nc] as number] as number) < Infinity) {
    clsOrder[nc] = ord[nc] as number;
    nc++;
  }
  return { nc, mine };
}

/** One river card `c` of the current key: his holdings by turn region and river region, the Horse's wins (halves). */
function planCard(v: PlanVariant, c: number, base: number, nc: number, mine: number): void {
  const { turnRegion, index, dead, m, w, removed, clsScore, clsOrder } = B;
  // the holdings that hold the river card leave the range for this card
  let nOut = 0;
  for (let x = 0; x < 52; x++) {
    if (x === c || dead[x]) continue;
    const i = index[x < c ? x * 52 + c : c * 52 + x] as number;
    if (i < 0) continue;
    const k = v.slotOf[i] as number;
    v.cg[k * R + (turnRegion[i] as number)]! -= 1;
    v.tot[k]! -= 1;
    removed[nOut++] = i;
  }
  let mTot = 0;
  for (let q = 0; q < nc; q++) mTot += v.tot[clsOrder[q] as number] as number;
  // regions by standing among the holdings left (ties share the mean position), as the reference plan's regionsOf
  let pos = 0;
  for (let a = 0; a < nc; ) {
    const sc = clsScore[clsOrder[a] as number] as number;
    let b = a;
    let grp = 0;
    while (b < nc && clsScore[clsOrder[b] as number] === sc) {
      grp += v.tot[clsOrder[b] as number] as number;
      b++;
    }
    if (grp > 0) {
      const r = regionOfShare(mTot > 1 ? (pos + pos + grp - 1) / 2 / (mTot - 1) : 0);
      const half = mine > sc ? 2 : mine === sc ? 1 : 0;
      for (let q = a; q < b; q++) {
        const k = clsOrder[q] as number;
        const x0 = v.tot[k] as number;
        if (!(x0 > 0)) continue;
        const g1 = v.tr[k] as number;
        if (g1 >= 0) {
          m[base + g1 * R + r]! += x0;
          w[base + g1 * R + r]! += x0 * half;
          continue;
        }
        for (let g = 0; g < R; g++) {
          const x = v.cg[k * R + g] as number;
          if (!(x > 0)) continue;
          m[base + g * R + r]! += x;
          w[base + g * R + r]! += x * half;
        }
      }
    }
    pos += grp;
    a = b;
  }
  for (let q = 0; q < nOut; q++) {
    const i = removed[q] as number;
    const k = v.slotOf[i] as number;
    v.cg[k * R + (turnRegion[i] as number)]! += 1;
    v.tot[k]! += 1;
  }
}

/**
 * The plan's card table for the Horse's `hero` on the turn `board4`; null when the cards do not make a turn. The
 * returned m and w are views on module buffers, valid until the next call.
 */
export function holdemTurnPlanCells(
  hero: readonly Card[],
  board4: readonly Card[]
): HoldemTurnPlanCells | null {
  if (hero.length !== 2 || board4.length !== 4) return null;
  const { dead, ids, ha, hb, score, packed, turnRegion, index, group } = B;
  dead.fill(0);
  const suitCount = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const id = holdemCardId(board4[i] as Card);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
    ids[i] = id;
    suitCount[id & 3] = (suitCount[id & 3] as number) + 1;
  }
  const h0 = holdemCardId(hero[0] as Card);
  const h1 = holdemCardId(hero[1] as Card);
  if (h0 < 0 || h1 < 0 || h0 === h1 || dead[h0] || dead[h1]) return null;
  dead[h0] = 1;
  dead[h1] = 1;
  B.h0 = h0;
  B.h1 = h1;
  const bits4 = packHoldemBoardBits(ids, 4);
  let n = 0;
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      ha[n] = a;
      hb[n] = b;
      n++;
    }
  }
  if (n < 2) return null;
  // turn regions by standing (ties share the mean position), exactly as the reference plan's regionsOf, by the same
  // classes (on the turn a flush needs three of a suit on the board: both cards of it with three, one with four)
  let domT = -1;
  for (let s2 = 0; s2 < 4; s2++) if ((suitCount[s2] as number) >= 3) domT = s2;
  const tv = planVariant(n, domT, domT >= 0 && (suitCount[domT] as number) >= 4, B.turnVariant);
  let nc = 0;
  for (let k = 0; k < tv.k; k++) {
    const i = tv.mem[tv.memStart[k] as number] as number;
    const v = scoreHoldemPlus2Ids(bits4, ha[i] as number, hb[i] as number, false);
    score[k] = v;
    packed[nc++] = v * 4096 + k;
  }
  const order = packed.subarray(0, nc).sort();
  for (let a = 0, pos = 0; a < nc; ) {
    const v = score[((order[a] as number) % 4096) | 0] as number;
    let b = a;
    let grp = 0;
    while (b < nc && score[((order[b] as number) % 4096) | 0] === v) {
      grp += tv.tot[((order[b] as number) % 4096) | 0] as number;
      b++;
    }
    const g = regionOfShare((pos + pos + grp - 1) / 2 / (n - 1));
    for (let q = a; q < b; q++) B.fill[((order[q] as number) % 4096) | 0] = g;
    pos += grp;
    a = b;
  }
  for (let i = 0; i < n; i++) turnRegion[i] = B.fill[tv.slotOf[i] as number] as number;
  const cnt = zeros();
  for (let i = 0; i < n; i++)
    cnt[turnRegion[i] as number] = (cnt[turnRegion[i] as number] as number) + 1;
  for (let i = 0; i < n; i++) index[(ha[i] as number) * 52 + (hb[i] as number)] = i;
  for (const v of B.variants) v.built = false;
  B.ro.fill(Number.NaN);
  B.m.fill(0);
  B.w.fill(0);
  // river cards of one rank that leave the same flush suit (and are, or are not, of it) score every holding alike:
  // their classes are scored and sorted once; only the holdings each card removes differ
  let cards = 0;
  for (let rank = 0; rank < 13; rank++)
    for (let dom = -1; dom < 4; dom++)
      for (let of = 0; of < 2; of++) {
        let g = 0;
        for (let su = 0; su < 4; su++) {
          const c = rank * 4 + su;
          if (dead[c]) continue;
          let d = -1;
          for (let s2 = 0; s2 < 4; s2++)
            if ((suitCount[s2] as number) + (su === s2 ? 1 : 0) >= 3) d = s2;
          if (d !== dom || (su === dom ? 1 : 0) !== of) continue;
          group[g++] = c;
        }
        if (g === 0) continue;
        const boardS = dom >= 0 ? (suitCount[dom] as number) + of : 0;
        const v = planVariant(n, dom, boardS >= 4);
        const key = planScoreKey(v, g, boardS);
        for (let q = 0; q < g; q++) {
          planCard(v, group[q] as number, cards * RR, key.nc, key.mine);
          cards++;
        }
      }
  for (let i = 0; i < n; i++) index[(ha[i] as number) * 52 + (hb[i] as number)] = -1;
  return { cards, cnt, m: B.m.subarray(0, cards * RR), w: B.w.subarray(0, cards * RR) };
}

/** HorseHoldemTurnRiverPlan's barrelOf: the barrel shares over the regions his range holds and each region's chance. */
function barrelOf(
  mass: readonly number[],
  river: HoldemFacingBetRegions
): { share: number[]; p: number[] } | null {
  let tot = 0;
  for (let r = 0; r < R; r++) tot += mass[r] as number;
  if (!(tot > 0)) return null;
  const share = zeros();
  let cs = 0;
  for (let r = 0; r < R; r++)
    if ((mass[r] as number) > 0 && fin(river[r]) && (river[r] as number) > 0) {
      share[r] = river[r] as number;
      cs += river[r] as number;
    }
  if (!(cs > 0)) return null;
  let top = 0;
  const ratio = zeros();
  for (let r = 0; r < R; r++) {
    share[r] = (share[r] as number) / cs;
    if ((share[r] as number) > 0) {
      ratio[r] = (share[r] as number) / ((mass[r] as number) / tot);
      if ((ratio[r] as number) > top) top = ratio[r] as number;
    }
  }
  const p = zeros();
  for (let r = 0; r < R; r++) p[r] = top > 0 ? (ratio[r] as number) / top : 0;
  return { share, p };
}

export interface HoldemTurnPlanCellsSpot extends HoldemTurnRiverPlanSpot {
  /** the Horse calls his river barrel when the river price clears this many of its errors (the reference plan: 1) */
  riverCallZ: number;
}

/**
 * The turn call's value over the fold with the river played to the plan (HorseHoldemTurnRiverPlan's planValue, by
 * the class table), for his turn shares `turnShare`. Null when nothing can be priced.
 */
export function holdemTurnPlanCellsValue(
  cells: HoldemTurnPlanCells,
  turnShare: HoldemFacingBetRegions,
  spot: HoldemTurnPlanCellsSpot
): HoldemTurnRiverPlanValue | null {
  if (
    !(spot.toCall > 0) ||
    !(spot.winnable > 0) ||
    !fin(spot.rake) ||
    spot.rake < 0 ||
    spot.rake >= 1 ||
    !fin(spot.behind) ||
    spot.behind < 0 ||
    !fin(spot.riverRatio) ||
    spot.riverRatio < 0 ||
    !fin(spot.riverCallZ)
  )
    return null;
  // one holding of each turn region weighs his share of the region spread over its holdings
  const wt = zeros();
  let tw = 0;
  for (let g = 0; g < R; g++) {
    const s = turnShare[g] as number;
    if ((cells.cnt[g] as number) > 0 && fin(s) && s > 0) {
      wt[g] = s / (cells.cnt[g] as number);
      tw += s;
    }
  }
  if (!(tw > 0)) return null;
  for (let g = 0; g < R; g++) wt[g] = (wt[g] as number) / tw;
  const pot1 = spot.winnable + spot.toCall;
  const keepRake = 1 - spot.rake;
  const bet = Math.min(spot.riverRatio * pot1, spot.behind);
  let cards = 0;
  let sum = 0;
  let barrelSum = 0;
  let callSum = 0;
  let eqSum = 0;
  const mass = zeros();
  const wins = zeros();
  for (let j = 0; j < cells.cards; j++) {
    const base = j * RR;
    let tot = 0;
    let win = 0;
    for (let r = 0; r < R; r++) {
      let ms = 0;
      let ws = 0;
      for (let g = 0; g < R; g++) {
        const x = wt[g] as number;
        if (!(x > 0)) continue;
        ms += x * (cells.m[base + g * R + r] as number);
        ws += (x * (cells.w[base + g * R + r] as number)) / 2;
      }
      mass[r] = ms;
      wins[r] = ws;
      tot += ms;
      win += ws;
    }
    if (!(tot > 0)) continue;
    cards++;
    eqSum += win / tot;
    const b0 = bet > 0 ? barrelOf(mass, spot.river.share) : null;
    if (!b0) {
      sum += (win / tot) * pot1 * keepRake;
      continue;
    }
    let implied = 0;
    for (let r = 0; r < R; r++) implied += ((mass[r] as number) / tot) * (b0.p[r] as number);
    const p = holdemTurnRiverPlanBarrelChance(b0.p, implied, spot.barrels);
    const regionWins = zeros();
    let barrel = 0;
    let checkWins = 0;
    for (let r = 0; r < R; r++) {
      const ms = mass[r] as number;
      if (!(ms > 0)) continue;
      regionWins[r] = (wins[r] as number) / ms;
      barrel += (ms / tot) * (p[r] as number);
      checkWins += ((wins[r] as number) / tot) * (1 - (p[r] as number));
    }
    const price = holdemFacingBetPrice(
      regionWins,
      { share: b0.share, n: spot.river.n },
      pot1 + bet,
      bet,
      spot.rake
    );
    const call = price !== null && price.value > spot.riverCallZ * price.error;
    sum +=
      barrel * (call ? (price as HoldemFacingBetPrice).value : 0) + checkWins * pot1 * keepRake;
    barrelSum += barrel;
    if (call) callSum += barrel;
  }
  if (cards === 0) return null;
  const value = sum / cards - spot.toCall;
  if (!fin(value)) return null;
  return {
    value,
    barrel: barrelSum / cards,
    riverCall: barrelSum > 0 ? callSum / barrelSum : 0,
    equity: eqSum / cards,
  };
}
