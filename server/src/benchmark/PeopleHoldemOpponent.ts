/**
 * THE PEOPLE OPPONENT OF THE GRADING HARNESS, HOLD'EM (2026-12-01, HORSE DECISIONS lane, owner order of
 * 2026-12-01 9:13 AM CST). A scripted seat for gradeProbe (HorseGradeHarness.ts) that folds, calls, raises and bets
 * at the frequencies people on this platform were measured to play (PeopleHoldemFrequencies.v1.ts: Hold'em cash,
 * people only, 14,141 hands, 87 people).
 *
 * Why it exists. The harness could grade a Hold'em option only against other Horses (the mirror) or against scripted
 * seats that no person resembles (one never folds, the others open by a fixed rule). On 2026-11-28 the dark option
 * horseSlowplayIsPriced read +0.08 +/- 0.49 bb/100 pooled and gained only against the seat that never folds, while a
 * replay of real hands against people read +2.79 +/- 1.18 bb per changed decision. No opponent in the harness had
 * people's measured frequencies.
 *
 * What it is, stated so it cannot be read as more than it is:
 *  - WHAT IS MEASURED: how often people fold, call, raise and bet in each situation, and how big they wager.
 *  - WHAT IS NOT MEASURED: which hands they do it with. The seat orders its holdings by strength and plays the
 *    measured shares as thresholds: it folds its weakest share, raises (or bets) its strongest share and calls or
 *    checks between. People do not sort their hands this cleanly (they bluff, and they slowplay), so the seat's
 *    betting range is stronger, hand for hand, than a person's range at the same frequency.
 *  - STRENGTH. Preflop, a first decision: the holding's percentile among all starting hands. Every other decision:
 *    the holding's place among the holdings this seat itself has held in the same cell (a running rank kept in the
 *    world, so the seats that actually reach a spot play its measured shares); postflop the measure ranked is equity
 *    against one random holding. The first PEOPLE_HOLDEM_WARMUP decisions of a cell have no rank to read and draw a
 *    deterministic unit from the cards and the public state instead (right frequency, unsorted hands).
 *  - SIZES. A deterministic draw from the measured sizes of the same kind of wager, clamped to the legal range.
 *  - A cell with fewer than `minCellN` (30) measured decisions is not played: the next wider level is, down to the
 *    street's pooled figure (peopleHoldemRate says which level answered).
 *  - Every decision is this seat's own: it never asks the production Horse, so it draws nothing from a Horse's
 *    strategy randomness. Same seed, same world history: same decisions.
 *
 * Offline only. No production caller.
 */
import { exploiterSpotHelpers } from './ExploiterLeague.js';
import type { GradeSeatPolicyFactory } from './HorseGradeHarness.js';
import type { LeagueSeatSpot } from './HorseLeague.js';
import { PEOPLE_HOLDEM_FREQUENCIES_V1 } from './PeopleHoldemFrequencies.v1.js';

const H = exploiterSpotHelpers;
const T = PEOPLE_HOLDEM_FREQUENCIES_V1;

/** decisions of a cell played on a drawn unit before the running rank is read */
export const PEOPLE_HOLDEM_WARMUP = 20;

export type PeopleHoldemFamily =
  | 'unbet'
  | 'face_bet'
  | 'face_raise'
  | 'pre_first_in'
  | 'pre_limped'
  | 'pre_option'
  | 'pre_face_open'
  | 'pre_face_3bet';

export interface PeopleHoldemRate {
  /** the table key that answered (the most specific level with at least minCellN decisions) */
  key: string;
  /** the full key of the spot */
  asked: string;
  /** true when a wider level answered because the spot's own cell is too thin */
  fellBack: boolean;
  n: number;
  people: number;
  /** share of the cell's decisions made by its most active person */
  topShare: number;
  /** share of decisions that fold (0 where a check is free) */
  fold: number;
  /** share of decisions that wager (bet or raise) */
  raise: number;
}

/**
 * People's measured shares for one spot: the most specific cell with at least `minCellN` decisions, dropping the
 * last key until one qualifies; the street's pooled figure answers when nothing else does.
 */
export function peopleHoldemRate(
  family: PeopleHoldemFamily,
  street: string,
  keys: readonly string[]
): PeopleHoldemRate {
  const asked = [family, street, ...keys].join('.');
  for (let k = keys.length; k >= 0; k--) {
    const key = [family, street, ...keys.slice(0, k)].join('.');
    const c = T.cells[key];
    if (!c) continue;
    if (c[0] >= T.minCellN || k === 0)
      return {
        key,
        asked,
        fellBack: key !== asked,
        n: c[0],
        people: c[1],
        topShare: c[2] / c[0],
        fold: c[3] / c[0],
        raise: c[4] / c[0],
      };
  }
  throw new Error(`people Hold'em table has no cell for ${asked}`);
}

interface StreetRead {
  wagers: number;
  checks: number;
  calls: number;
  folds: number;
  lastAggressor: string | null;
}
/** What happened on one street, from the public history. An all-in counts as a wager only when it raised the level. */
function readStreet(s: LeagueSeatSpot, stage: string): StreetRead {
  const r: StreetRead = { wagers: 0, checks: 0, calls: 0, folds: 0, lastAggressor: null };
  let level = stage === 'preflop' ? s.bigBlind : 0;
  for (const a of s.history) {
    if (a.stage !== stage) continue;
    if (a.action === 'fold') r.folds++;
    else if (a.action === 'check') r.checks++;
    else if (a.action === 'call') r.calls++;
    else if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      if ((a.amount ?? 0) > level + 1e-9) {
        level = a.amount ?? 0;
        r.wagers++;
        r.lastAggressor = a.userId;
      } else if (a.action === 'all_in') r.calls++;
    }
  }
  return r;
}

export interface PeopleHoldemSpot {
  family: PeopleHoldemFamily;
  street: string;
  keys: string[];
}

/** The situation a spot is, in the table's own terms (the same definitions the measurement query uses). */
export function peopleHoldemSpot(s: LeagueSeatSpot): PeopleHoldemSpot {
  const now = readStreet(s, s.stage);
  if (s.stage === 'preflop') {
    const table = s.numSeats <= 2 ? 'hu' : 'ring';
    if (now.wagers >= 2) return { family: 'pre_face_3bet', street: 'preflop', keys: [] };
    if (now.wagers === 1) return { family: 'pre_face_open', street: 'preflop', keys: [table] };
    if (s.toCall <= 0) return { family: 'pre_option', street: 'preflop', keys: [table] };
    if (now.calls > 0) return { family: 'pre_limped', street: 'preflop', keys: [table] };
    if (table === 'hu') return { family: 'pre_first_in', street: 'preflop', keys: ['hu'] };
    const behind = s.numSeats - 1 - now.folds;
    return {
      family: 'pre_first_in',
      street: 'preflop',
      keys: ['ring', behind <= 1 ? 'sb' : behind === 2 ? 'button' : 'early'],
    };
  }
  const players = s.liveCount <= 2 ? 'hu' : 'mw';
  if (s.toCall > 0) {
    if (now.wagers >= 2) return { family: 'face_raise', street: s.stage, keys: [players] };
    const before = Math.max(1e-9, s.pot - s.toCall);
    const share = s.toCall / before;
    const band = share <= 0.4 ? 'small' : share <= 0.7 ? 'medium' : 'large';
    return { family: 'face_bet', street: s.stage, keys: [band, players] };
  }
  const prev = s.stage === 'flop' ? 'preflop' : s.stage === 'turn' ? 'flop' : 'turn';
  const last = readStreet(s, prev).lastAggressor;
  return {
    family: 'unbet',
    street: s.stage,
    keys: [
      last === null ? 'N' : last === s.userId ? 'SELF' : 'OTHER',
      now.checks > 0 ? 'checked_to' : 'first',
      players,
    ],
  };
}

/** mid-rank of x among the values seen, in [0, 1] */
function midRank(seen: readonly number[], x: number): number {
  let below = 0;
  let equal = 0;
  for (const v of seen) {
    if (v < x) below++;
    else if (v === x) equal++;
  }
  return (below + equal / 2) / seen.length;
}

const SALT_RANK = 0x70e091;
const SALT_SIZE = 0x51e2e5;

/** one of the 20 measured quantile midpoints of a kind of wager, drawn deterministically from the spot */
function sizeOf(s: LeagueSeatSpot, kind: string): number {
  const q = T.sizes[kind]!.q;
  return q[Math.min(q.length - 1, Math.floor(H.hashRand(s, SALT_SIZE) * q.length))]!;
}

/** The wager people make here, as a legal action (exploiterSpotHelpers.wager clamps to the legal range). */
function peopleWager(s: LeagueSeatSpot, family: PeopleHoldemFamily) {
  if (s.stage === 'preflop') {
    if (family === 'pre_face_open' || family === 'pre_face_3bet')
      return H.wager(s, sizeOf(s, 'threebet.preflop') * s.currentBet);
    return H.wager(s, sizeOf(s, 'open.preflop') * s.bigBlind);
  }
  if (s.toCall > 0) return H.wager(s, sizeOf(s, `raise.${s.stage}`) * s.currentBet);
  return H.wager(s, s.myBet + sizeOf(s, `bet.${s.stage}`) * s.pot);
}

export interface PeopleHoldemPolicyOptions {
  /** called once per decision with the cell that answered and the action returned (tests, reports) */
  onDecision?: (e: {
    rate: PeopleHoldemRate;
    spot: PeopleHoldemSpot;
    action: string;
    amount?: number;
    seat: LeagueSeatSpot;
  }) => void;
}

/**
 * The people opponent: seat 0 of gradeProbe. `probe people nlh ...` on the command line (scripts/horse-grade.ts).
 * Hold'em only: the table was measured on Hold'em cash.
 */
export const gradePeopleHoldemPolicy =
  (o: PeopleHoldemPolicyOptions = {}): GradeSeatPolicyFactory =>
  (world) =>
  (s) => {
    if (s.variant !== 'nlh')
      throw new Error(`the people Hold'em opponent cannot play ${s.variant}`);
    const spot = peopleHoldemSpot(s);
    const rate = peopleHoldemRate(spot.family, spot.street, spot.keys);
    let q: number;
    if (s.stage === 'preflop' && !H.iActedThisStreet(s)) q = H.prePct(s);
    else {
      const x = s.stage === 'preflop' ? H.prePct(s) : H.quietEquity(s);
      const all = (world.state.peopleHoldemSeen ??= {}) as Record<string, number[]>;
      const seen = (all[rate.key] ??= []);
      q = seen.length >= PEOPLE_HOLDEM_WARMUP ? midRank(seen, x) : H.hashRand(s, SALT_RANK);
      seen.push(x);
    }
    const canWager = s.legalActions.some((a) => a === 'bet' || a === 'raise' || a === 'all_in');
    let d: { action: string; amount?: number };
    if (s.toCall <= 0)
      d = q >= 1 - rate.raise && canWager ? peopleWager(s, spot.family) : { action: 'check' };
    else if (q < rate.fold) d = { action: 'fold' };
    else if (q >= 1 - rate.raise && canWager) d = peopleWager(s, spot.family);
    else d = H.call(s);
    o.onDecision?.({ rate, spot, action: d.action, amount: d.amount, seat: s });
    return d;
  };
