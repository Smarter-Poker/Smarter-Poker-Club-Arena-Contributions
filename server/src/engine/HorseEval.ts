import type { HorseRangeSampleUse } from './HorseRangeConsumptionReceipt.js';
import { noteFire } from './BrainTelemetry.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * HORSE EVAL — Hand Evaluators, Monte Carlo Equity, Preflop Scores (V7 split)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Extracted verbatim from HorseLogic.ts (V7 — 2026-07-24) purely to keep each
 * module a reviewable size; ZERO behavior change. Contains:
 *  - the fast xorshift PRNG shared by decision mixing and MC deals
 *  - variant helpers (hole counts, Omaha/pot-limit flags, deck selection)
 *  - the zero-allocation hand evaluators (holdem/short-deck/Omaha hi/lo,
 *    partial-board Omaha) used by both equity sim and street IQ
 *  - simulateEquity: range-conditioned rejection-sampled Monte Carlo with the
 *    V7 adaptive early exit (checkpointed, threshold-distance gated)
 *  - preflop percentile scores per variant + the preflop equity cache
 *
 * V8 (2026-07-24) additions:
 *  - HiLoSplit: hi/lo/scoop/quarter decomposition for plo8, filled inside the
 *    same MC loop at zero extra cost
 *  - omahaDrawQuality: nut vs dominated flush draws + wrap detection by
 *    direct out-enumeration (lazy, semi-bluff band only)
 *  - A23 counterfeit backup bonus in the O8 preflop score
 *
 * NEVER refer to the horses as "bots" — they are HORSES only.
 */

import type { Card } from '../types.js';
import { isBoardOnlyRiverHand } from './HorseBoardContact.js';
import {
  CONTINUATION_POLICY,
  continuationStrength,
  type TournamentContinuationStreet,
} from './HorseTournamentContinuation.js';
import { fiveCardScoreOfMasks, scoreFiveCards } from './HorseFiveCardScore.js';
import { SUITS, RANKS, RANK_VALUES } from './PokerEngine.js';
import {
  holeCardCount,
  isOmahaVariant,
  isHiLoVariant,
  isShortDeckVariant,
} from './VariantRules.js';
import { isPotLimitVariant, isFixedLimitVariant } from './BettingStructure.js';
import { equityGovernor, governedIterations } from './EquityLoadGovernor.js';
import {
  OMAHA_FAST_TRIPLE_STRIDE,
  omahaFastBestPre,
  omahaFastCard,
  omahaFastPairsInto,
} from './HorseOmahaFastScore.js';
import { isPlo45High } from './HorsePlo45High.js';

/**
 * V13's precision floor for banded multiway Omaha. It applies at FULL
 * precision only — see the note at its use site: it is a way to spend headroom
 * the engine has, never a way to overrule the governor when it has none.
 */
export const BANDED_OMAHA_FLOOR_ITERATIONS = 120;

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

// ═══════════════════════════════════════════════════════════════════════════════
// FAST PRNG — strategy mixing does not need crypto randomness, it needs speed.
// (Card dealing uses CryptoRandom; this is only for decision mixing + MC deals.)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Seed selection.
 *
 * This was `Date.now() ^ 0x9e3779b9`, unconditionally — and it was the real
 * source of the long-standing `HorseLogic V10` test flakiness. Seeding
 * Math.random in the test file did nothing for it, because the V10 A/B blocks
 * drive simulateEquity, which draws from HERE. Every run got a different stream,
 * so two statistical assertions flipped red roughly one run in three and taught
 * everyone to re-run a red suite instead of reading it.
 *
 *   - HORSE_FUZZ_SEED=<n>  pin the stream explicitly (tests, or reproducing a
 *                          specific decision sequence while debugging)
 *   - under vitest         pinned automatically, so the suite is reproducible
 *                          without every test file having to remember to do it
 *   - otherwise            time-seeded, so production restarts are not
 *                          correlated with each other
 */
const FAST_RNG_SEED =
  Number(process.env.HORSE_FUZZ_SEED) || (process.env.VITEST ? 0x5eed1e : Date.now() ^ 0x9e3779b9);

// xorshift32 is a fixed point at 0 — a zero state emits zeros forever — so the
// seed is forced non-zero here and in seedFastRandom.
let rngState = FAST_RNG_SEED >>> 0 || 1;

/** Pin the strategy/Monte-Carlo stream. Exported for tests and for replaying a decision. */
export function seedFastRandom(seed: number): void {
  // horseEstimatesAreSeededPerNode v2: a caller that pins the stream itself inside a node frame (outside a seeded
  // entry) opens a CALLER PIN: its own seed governs its sample until it restores the stream it saved.
  if (estimateFrameSeed !== 0 && estimateEntryDepth === 0) {
    if (!estimateCallerPinOpen) {
      estimateCallerPinOpen = true;
      estimateCallerPinState = rngState;
    }
    estimateCallerPinDepth++;
  }
  rngState = seed >>> 0 || 1;
}

/**
 * V12.3: snapshot / restore the stream position.
 *
 * `rngState` is a MODULE GLOBAL shared by every live decision — bluff dice,
 * sizing jitter, Monte Carlo sampling. The self-play league seeds it once per
 * synthetic hand, which silently rewinds the live stream to a value derived
 * entirely from the run date (see HorseLeague.runMatchup, which now brackets
 * every matchup with these two calls). Without the bracket, live decisions
 * made after a league run draw from a publicly predictable stream — the exact
 * property the boot-time seed at the top of this file exists to prevent.
 */
export function saveFastRandom(): number {
  if (estimateFrameSeed !== 0 && estimateEntryDepth === 0) {
    if (estimateCallerPinStack.length >= ESTIMATE_CALLER_PIN_STACK_MAX) {
      estimateCallerPinStack.shift();
    }
    estimateCallerPinStack.push({
      state: rngState,
      wasPinned: estimateCallerPinOpen,
      pinState: estimateCallerPinState,
      pinDepth: estimateCallerPinDepth,
    });
  }
  return rngState;
}

export function restoreFastRandom(state: number): void {
  rngState = state >>> 0 || 1;
  // horseEstimatesAreSeededPerNode v2: putting back a stream saved inside the frame restores the caller-pin state
  // that was in force at save time (even if draws occurred between saveFastRandom and seedFastRandom, or pins were
  // nested). Falls back to matching estimateCallerPinState when saveFastRandom ran before openEstimateFrame.
  if (estimateFrameSeed !== 0 && estimateEntryDepth === 0) {
    for (let i = estimateCallerPinStack.length - 1; i >= 0; i--) {
      if (estimateCallerPinStack[i]!.state === rngState) {
        const entry = estimateCallerPinStack[i]!;
        if (estimateCallerPinOpen) {
          estimateCallerPinOpen = entry.wasPinned;
          estimateCallerPinState = entry.pinState;
          estimateCallerPinDepth = entry.pinDepth;
          estimateCallerPinStack.length = i;
        } else {
          estimateCallerPinStack.splice(i, 1);
        }
        return;
      }
    }
    if (estimateCallerPinOpen && rngState === estimateCallerPinState) {
      estimateCallerPinOpen = false;
      estimateCallerPinDepth = 0;
    }
  }
}

/**
 * ═══ SEEDED ESTIMATES (horseEstimatesAreSeededPerNode, default OFF; PLO-OWNER lead-14 lane MCSEED, 2026-12-04) ═══
 * Owner 2026-12-03: "the same spot must be decided the same way every time". `rngState` above is ONE stream shared
 * by the class-A dice and the Monte Carlo estimates, time-seeded per process: the same node priced its equity on a
 * different sample on every run, so even a fully priced decision could flip near its threshold.
 *
 * With the option on, HorseLogic.decide opens ONE estimate frame per postflop node (openEstimateFrame, the node
 * seed from HorseEstimateNodeSeed.ts). Inside it every class-B entry point (simulateEquity, the correlated
 * multi-board equity, the V32 defence sampler, the joint / variant range samplers) draws from a stream seeded by
 * hash(node seed, site, the call's own inputs), and the live stream is saved before and put back after, so the
 * class-A dice see the live stream exactly as if no Monte Carlo had run. A call nested in a seeded call does not
 * re-seed (it is already deterministic). Sample counts are unchanged. preflopEquity's cache is filled by earlier
 * decisions on the live stream, so inside a frame it reads a separate cache whose values are seeded by the call's
 * inputs alone (the same in every process). Off (every production decision today): the frame is never opened and
 * every entry point takes its old path (one comparison).
 */
export const ESTIMATE_SEED_SCHEME_VERSION = 1;
/** Census site ids of the class-B entry points the frame seeds (HorseDecisionRollCensus class B). */
export const ESTIMATE_SITE = Object.freeze({
  SIM: 0x51,
  MULTI: 0x52,
  PFEQ: 0x53,
  GTO32: 0x54,
  JOINT: 0x55,
  OVAR: 0x56,
  RVAR: 0x57,
});
/** The open frame's node seed; 0 = no frame. */
let estimateFrameSeed = 0;
/** > 0 while a seeded (or traced) entry call runs: nested entry points do not re-seed. */
let estimateEntryDepth = 0;
/**
 * v2 CALLER PIN: true while a caller inside the frame has pinned the stream itself with seedFastRandom (e.g.
 * HorseOmahaOopChecks omahaBareOverpairFlopFacingBetVerdict seeds by its cards): its estimates are ALREADY
 * deterministic, so the frame leaves them on the caller's own sample (identical ON and OFF). Closed by
 * restoreFastRandom(the state saved before the pin) and, in any case, when the frame closes.
 */
interface EstimateCallerPinSave {
  state: number;
  wasPinned: boolean;
  pinState: number;
  pinDepth: number;
}
interface EstimateFrameSaved {
  frameSeed: number;
  callerPinOpen: boolean;
  callerPinState: number;
  callerPinDepth: number;
  callerPinStack: EstimateCallerPinSave[];
}
const ESTIMATE_CALLER_PIN_STACK_MAX = 64;
let estimateCallerPinOpen = false;
let estimateCallerPinState = 0;
let estimateCallerPinDepth = 0;
let estimateCallerPinStack: EstimateCallerPinSave[] = [];
const estimateFrameStack: EstimateFrameSaved[] = [];
export function estimateCallerPinIsOpen(): boolean {
  return estimateCallerPinOpen;
}
/** Test / grading hook: when set, every top-level entry call appends {site, key, value}. Null in production. */
export interface SeededEstimateTraceEntry {
  site: number;
  key: number;
  value: number;
  seeded: boolean;
}
let estimateTrace: SeededEstimateTraceEntry[] | null = null;
/** Seeded entry calls made since the process started (a decision reads the difference: the per-hand receipt). */
let estimateSeededCalls = 0;
export function estimateSeededCallCount(): number {
  return estimateSeededCalls;
}
export function setSeededEstimateTrace(trace: SeededEstimateTraceEntry[] | null): void {
  estimateTrace = trace;
}
/** Open the node's estimate frame; returns the previous frame seed for closeEstimateFrame. */
export function openEstimateFrame(nodeSeed: number): number {
  const previous = estimateFrameSeed;
  estimateFrameStack.push({
    frameSeed: previous,
    callerPinOpen: estimateCallerPinOpen,
    callerPinState: estimateCallerPinState,
    callerPinDepth: estimateCallerPinDepth,
    callerPinStack: estimateCallerPinStack,
  });
  estimateFrameSeed = nodeSeed >>> 0 || 1;
  estimateCallerPinOpen = false;
  estimateCallerPinState = 0;
  estimateCallerPinDepth = 0;
  estimateCallerPinStack = [];
  return previous;
}
export function closeEstimateFrame(previous: number): void {
  const nextSeed = previous >>> 0;
  estimateFrameSeed = nextSeed;
  const popped = estimateFrameStack.pop();
  if (nextSeed !== 0 && popped && popped.frameSeed === nextSeed) {
    estimateCallerPinOpen = popped.callerPinOpen;
    estimateCallerPinState = popped.callerPinState;
    estimateCallerPinDepth = popped.callerPinDepth;
    estimateCallerPinStack = popped.callerPinStack;
  } else {
    // v2: a caller pin never outlives its node (the next decision is seeded by its own node).
    if (nextSeed === 0) estimateFrameStack.length = 0;
    estimateCallerPinOpen = false;
    estimateCallerPinState = 0;
    estimateCallerPinDepth = 0;
    estimateCallerPinStack = [];
  }
}
export function estimateFrameIsOpen(): boolean {
  return estimateFrameSeed !== 0;
}
export function estimateSeedMix(h: number, x: number): number {
  h = Math.imul((h ^ (x >>> 0)) >>> 0, 0x01000193) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}
function estimateSeedMixNumber(h: number, n: number): number {
  if (!Number.isFinite(n))
    return estimateSeedMix(h, n > 0 ? 0x7f800000 : n < 0 ? 0xff800000 : 0x7fc00000);
  if (Number.isInteger(n) && Math.abs(n) < 0x80000000)
    return estimateSeedMix(estimateSeedMix(h, 0x1d), n | 0);
  const scaled = Math.round(n * 1e6);
  return estimateSeedMix(estimateSeedMix(h, Math.floor(scaled / 0x100000000) | 0), scaled >>> 0);
}
export function estimateSeedMixString(h: number, s: string): number {
  h = estimateSeedMix(h, s.length);
  for (let i = 0; i < s.length; i++) h = estimateSeedMix(h, s.charCodeAt(i));
  return h;
}
/** Hash of a call's inputs: primitives, arrays and plain objects of primitives (depth <= 4). Functions, typed
 *  arrays, maps and sets (collectors, scratch) are skipped: they are outputs, not inputs. */
function estimateSeedMixValue(h: number, v: unknown, depth: number): number {
  if (v === null || v === undefined) return estimateSeedMix(h, v === null ? 0x6e : 0x75);
  switch (typeof v) {
    case 'number':
      return estimateSeedMixNumber(h, v);
    case 'string':
      return estimateSeedMixString(h, v);
    case 'boolean':
      return estimateSeedMix(h, v ? 0x74 : 0x66);
    case 'object': {
      if (depth >= 4) return estimateSeedMix(h, 0x2e);
      if (Array.isArray(v)) {
        h = estimateSeedMix(h, 0x5b ^ (v.length << 8));
        for (const x of v) h = estimateSeedMixValue(h, x, depth + 1);
        return h;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return estimateSeedMix(h, 0x3f);
      h = estimateSeedMix(h, 0x7b);
      for (const k of Object.keys(v as object)) {
        const x = (v as Record<string, unknown>)[k];
        if (typeof x === 'function') continue;
        h = estimateSeedMixString(h, k);
        h = estimateSeedMixValue(h, x, depth + 1);
      }
      return h;
    }
    default:
      return estimateSeedMix(h, 0x21);
  }
}
export function estimateInputKey(parts: readonly unknown[]): number {
  return estimateSeedMixValue(0x9e3779b9, parts, 0);
}
/** The stream seed of one entry call: the node, the site and the call's inputs (never the call's position). */
function estimateCallSeed(site: number, key: number): number {
  return estimateSeedMix(estimateSeedMix(estimateFrameSeed, site), key) || 1;
}
/** True when an entry point must go through estimateEntry (a frame or a trace is open, and not nested). */
function estimateEntryWanted(): boolean {
  return (estimateFrameSeed !== 0 || estimateTrace !== null) && estimateEntryDepth === 0;
}
function estimateEntry<T>(
  site: number,
  parts: readonly unknown[],
  run: () => T,
  valueOf: (r: T) => number
): T {
  const key = estimateInputKey(parts);
  // v2: under a caller pin the caller's own seed governs the sample (not re-seeded by the frame).
  const seeded = estimateFrameSeed !== 0 && !estimateCallerPinOpen;
  const saved = rngState;
  if (seeded) {
    rngState = estimateCallSeed(site, key);
    estimateSeededCalls++;
  }
  estimateEntryDepth++;
  try {
    const r = run();
    if (estimateTrace !== null) estimateTrace.push({ site, key, value: valueOf(r), seeded });
    return r;
  } finally {
    estimateEntryDepth--;
    if (seeded) rngState = saved;
  }
}
/**
 * The start of a sampler's own stream (JointRangeSampler, OmahaVariantSampler, RemainingVariantSampler read the
 * live stream position with saveFastRandom()). Inside a frame (and not nested in a seeded call): the site's seed
 * from the node (optionally keyed by call inputs `parts` so repeated calls on distinct inputs get distinct streams);
 * otherwise the live position, exactly as before.
 */
export function estimateStreamStart(site: number, parts?: unknown): number {
  if (estimateFrameSeed === 0 || estimateEntryDepth > 0 || estimateCallerPinOpen) return rngState;
  estimateSeededCalls++;
  const key = parts === undefined ? 0 : estimateInputKey(Array.isArray(parts) ? parts : [parts]);
  return estimateCallSeed(site, key);
}
/** Census site id of the node unit (v2): the stream state a decision unit hashes instead of the live position. */
export const ESTIMATE_UNIT_SITE = 0x58;
/**
 * v2 POSITION READERS (horseEstimatesAreSeededPerNode). A few decision units (omahaValueSizeIsUnreadable's size
 * band, omahaStrongHandSlowplayMix, omahaPricedMix) hash the live stream POSITION through omahaSlowplayUnit
 * without drawing: the position depends on how many dice were thrown before, so the same node got a different
 * size or action by run (class A, invisible to a draw-only census). Inside a frame the state they hash is the
 * node seed mixed with the site's salt: the unit is a function of the node alone. This makes them reproducible,
 * NOT priced (pricing them is the sizing / slowplay lanes' work). Outside a frame (option off): the live
 * position, exactly as saveFastRandom() returned it.
 */
export function estimateNodeUnitState(salt: number): number {
  if (estimateFrameSeed === 0) return rngState;
  estimateSeededCalls++;
  return estimateSeedMix(estimateSeedMix(estimateFrameSeed, ESTIMATE_UNIT_SITE), salt) || 1;
}
/**
 * A sampler handed a draw function (the V32 defence sampler): inside a frame (not nested), a local stream seeded
 * by (node, site, inputs); otherwise null and the caller keeps fastRandom. The live stream is never touched.
 */
export function estimateStreamFor(site: number, parts: readonly unknown[]): (() => number) | null {
  if (estimateFrameSeed === 0 || estimateEntryDepth > 0 || estimateCallerPinOpen) return null;
  estimateSeededCalls++;
  let state = estimateCallSeed(site, estimateInputKey(parts));
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x100000000;
  };
}

export function fastRandom(): number {
  // xorshift32 — ~4x faster than Math.random in tight MC loops and good enough
  rngState ^= rngState << 13;
  rngState ^= rngState >>> 17;
  rngState ^= rngState << 5;
  rngState >>>= 0;
  // V13 (2026-08-23): divide by 2^32, NOT 2^32-1. xorshift32's period covers
  // every non-zero state, so rngState hits 0xffffffff exactly once per period
  // and this returned EXACTLY 1.0. Every consumer here is
  // `Math.floor(fastRandom() * (n - i))`, which then yields `n - i`, so the
  // partial Fisher-Yates swapped in `deck[n]` — undefined — and extended the
  // array, corrupting the rest of that simulation. The undefined card reaches
  // scoreHoldem, throws on `.rank`, and HorseLogic.decide's safety net turns
  // it into a FOLD. Roughly one silent, unexplained fold of an arbitrary hand
  // per 2^32 draws, fleet-wide, with no telemetry. [0, 1) is the contract.
  return rngState / 0x100000000;
}

// ═══════════════════════════════════════════════════════════════════════════════
// VARIANT HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

export type VariantInfo = {
  holeCount: number;
  isOmaha: boolean;
  isHiLo: boolean;
  isShortDeck: boolean;
  isPotLimit: boolean;
  /** V35: fixed-limit betting (flh, flo8) — the brain plays a different game. */
  isFixedLimit: boolean;
  /** MC iterations per street decision (budgeted for <15ms total) */
  iterations: number;
};

export function variantInfo(gameVariant: string): VariantInfo {
  const v = (gameVariant || 'nlh').toLowerCase();
  // 2026-08-23: every field here was its own substring test, and `flo8` failed
  // all of them — the horses would have read Fixed Limit Omaha Hi-Lo as a
  // two-card Hold'em board and priced every decision off the wrong hand.
  // `isPotLimit` was `isOmaha`, which is now doubly wrong: flo8 is an Omaha
  // game that is NOT pot-limit, so ask BettingStructure rather than inferring.
  const isOmaha = isOmahaVariant(v);
  const holeCount = holeCardCount(v);
  return {
    holeCount,
    isOmaha,
    isHiLo: isHiLoVariant(v),
    isShortDeck: isShortDeckVariant(v),
    isPotLimit: isPotLimitVariant(v),
    isFixedLimit: isFixedLimitVariant(v),
    // V28 AUDIT FIX (2026-08-29): hi-lo tested AFTER the plo5/plo6 literals
    // (so a future plo5/plo6 hi-lo string takes the right branch), and raised
    // from 140 to 220 — each hi-lo iteration returns hi*0.5 + lo*0.5 with
    // quarter/scoop atoms, the WIDEST per-iteration variance in the engine,
    // and it had the second-smallest sample while scoop/quarter frequencies
    // were read as discrete strategy triggers at ~4pp standard error.
    iterations: isHiLoVariant(v)
      ? 220
      : v === 'plo6'
        ? 120
        : v === 'plo5'
          ? 170
          : isOmaha
            ? 220
            : 450,
  };
}

const FULL_DECK: Card[] = [];
for (const suit of SUITS) {
  for (const rank of RANKS) {
    FULL_DECK.push({ rank, suit });
  }
}
const SHORT_DECK_REMOVED = new Set(['2', '3', '4', '5']);
const SHORT_DECK_CARDS: Card[] = FULL_DECK.filter((c) => !SHORT_DECK_REMOVED.has(c.rank));

const cardKey = (c: Card): string => `${c.rank}${c.suit[0]}`;

// ═══════════════════════════════════════════════════════════════════════════════
// FAST HAND EVALUATOR — allocation-free, used ONLY inside the Monte Carlo loop.
// Produces a single comparable number per hand. Mirrors PokerEngine rankings
// including Short Deck rules (flush > full house, A-6-7-8-9 wheel).
// ═══════════════════════════════════════════════════════════════════════════════

// Scratch buffers reused across evaluations (single-threaded server).
const evRankCount = new Int32Array(15);
const evSuitCount = new Int32Array(4);
const evSuitMask = new Int32Array(4);
const SUIT_INDEX: Record<string, number> = { hearts: 0, diamonds: 1, clubs: 2, spades: 3 };

// Precomputed 15-bit rank-mask lookup tables (bits 2..14; total ~288 KB, built once at startup).
// Every entry matches scoreHoldemReference / straightTop / connectsBoard bit-for-bit.
const STRAIGHT_TOP_NORMAL = new Uint8Array(32768);
const STRAIGHT_TOP_SHORT = new Uint8Array(32768);
const TOP5_TB = new Int32Array(32768);
const TOP3_TB = new Int32Array(32768);
const TOP2_TB = new Int32Array(32768);
const TOP3_SHIFT = new Uint8Array(32768);
const TOP2_SHIFT = new Uint8Array(32768);
/** Bit r (2..14) is set iff `mask` has >= 4 ranks in some 5-rank window [top-4..top] containing r (top in 5..14). */
const OPEN_STRAIGHT_DRAW_WIN_MASK = new Uint16Array(32768);
{
  const NORM_WHEEL = (1 << 14) | (1 << 5) | (1 << 4) | (1 << 3) | (1 << 2);
  const SHORT_WHEEL = (1 << 14) | (1 << 9) | (1 << 8) | (1 << 7) | (1 << 6);
  for (let m = 0; m < 32768; m++) {
    const runs = m & (m >> 1) & (m >> 2) & (m >> 3) & (m >> 4) & 0x7fc;
    if (runs !== 0) {
      const top = 35 - Math.clz32(runs);
      STRAIGHT_TOP_NORMAL[m] = top;
      STRAIGHT_TOP_SHORT[m] = top;
    } else {
      if ((m & NORM_WHEEL) === NORM_WHEEL) STRAIGHT_TOP_NORMAL[m] = 5;
      if ((m & SHORT_WHEEL) === SHORT_WHEEL) STRAIGHT_TOP_SHORT[m] = 9;
    }

    let tb5 = 0;
    let tb3 = 0;
    let tb2 = 0;
    let found = 0;
    for (let r = 14; r >= 2 && found < 5; r--) {
      if (m & (1 << r)) {
        tb5 = tb5 * 16 + r;
        if (found < 3) tb3 = tb3 * 16 + r;
        if (found < 2) tb2 = tb2 * 16 + r;
        found++;
      }
    }
    TOP5_TB[m] = tb5;
    TOP3_TB[m] = tb3;
    TOP2_TB[m] = tb2;
    TOP3_SHIFT[m] = (found < 3 ? found : 3) * 4;
    TOP2_SHIFT[m] = (found < 2 ? found : 2) * 4;

    let drawWin = 0;
    for (let top = 14; top >= 5; top--) {
      let inWin = 0;
      let winBits = 0;
      for (let r = top; r > top - 5 && r >= 2; r--) {
        const bit = 1 << r;
        winBits |= bit;
        if (m & bit) inWin++;
      }
      if (inWin >= 4) drawWin |= winBits;
    }
    OPEN_STRAIGHT_DRAW_WIN_MASK[m] = drawWin;
  }
}

/** Find the top rank of a straight within a rank bitmask, or 0 if none. */
export function straightTop(mask: number, shortDeck: boolean): number {
  if ((mask & ~0x7fff) === 0) {
    return (shortDeck ? STRAIGHT_TOP_SHORT : STRAIGHT_TOP_NORMAL)[mask];
  }
  const runs = mask & (mask >> 1) & (mask >> 2) & (mask >> 3) & (mask >> 4) & 0x7fc;
  if (runs !== 0) return 35 - Math.clz32(runs);
  if (shortDeck) {
    const need = (1 << 14) | (1 << 9) | (1 << 8) | (1 << 7) | (1 << 6);
    if ((mask & need) === need) return 9;
  } else {
    const need = (1 << 14) | (1 << 5) | (1 << 4) | (1 << 3) | (1 << 2);
    if ((mask & need) === need) return 5;
  }
  return 0;
}

/**
 * Bitmask-based best-5-of-N Hold'em / Short Deck scorer. Zero allocations,
 * zero scratch-array clears, zero 13-rank loops; 100% bit-identical to
 * `scoreHoldemReference` for all legal 0-8 card deals (no rank count > 4).
 */
function scoreHoldemBitmasks(
  once: number,
  twice: number,
  thrice: number,
  four: number,
  sm0: number,
  sm1: number,
  sm2: number,
  sm3: number,
  sc0: number,
  sc1: number,
  sc2: number,
  sc3: number,
  shortDeck: boolean
): number {
  const straightTable = shortDeck ? STRAIGHT_TOP_SHORT : STRAIGHT_TOP_NORMAL;
  const flushMask = sc0 >= 5 ? sm0 : sc1 >= 5 ? sm1 : sc2 >= 5 ? sm2 : sc3 >= 5 ? sm3 : 0;
  if (flushMask !== 0) {
    const sfTop = straightTable[flushMask];
    if (sfTop > 0) return (sfTop === 14 ? 10 : 9) * 0x100000 + sfTop;
  }

  if (four !== 0) {
    const quad = 31 - Math.clz32(four);
    const kickerMask = once ^ (1 << quad);
    const kicker = kickerMask !== 0 ? 31 - Math.clz32(kickerMask) : 0;
    return 8 * 0x100000 + quad * 16 + kicker;
  }

  if (thrice !== 0) {
    const trips = 31 - Math.clz32(thrice);
    const fhPairMask = twice ^ (1 << trips);
    if (fhPairMask !== 0) {
      const catFullHouse = shortDeck ? 6 : 7;
      return catFullHouse * 0x100000 + trips * 16 + (31 - Math.clz32(fhPairMask));
    }
    if (flushMask !== 0) {
      const catFlush = shortDeck ? 7 : 6;
      return catFlush * 0x100000 + TOP5_TB[flushMask];
    }
    const st = straightTable[once];
    if (st > 0) return 5 * 0x100000 + st;
    const rem = once ^ (1 << trips);
    return 4 * 0x100000 + (trips << TOP2_SHIFT[rem]) + TOP2_TB[rem];
  }

  if (flushMask !== 0) {
    const catFlush = shortDeck ? 7 : 6;
    return catFlush * 0x100000 + TOP5_TB[flushMask];
  }

  const st = straightTable[once];
  if (st > 0) return 5 * 0x100000 + st;

  if (twice !== 0) {
    const pairHi = 31 - Math.clz32(twice);
    const otherPairs = twice ^ (1 << pairHi);
    if (otherPairs !== 0) {
      const pairLo = 31 - Math.clz32(otherPairs);
      // Note: must unmask ONLY pairHi and pairLo (not all of `twice`) so a
      // 7-card third pair can provide the highest kicker, matching scoreHoldemReference.
      const kickerMask = once ^ (1 << pairHi) ^ (1 << pairLo);
      const kicker = kickerMask !== 0 ? 31 - Math.clz32(kickerMask) : 0;
      return 3 * 0x100000 + pairHi * 256 + pairLo * 16 + kicker;
    }
    const rem = once ^ (1 << pairHi);
    return 2 * 0x100000 + (pairHi << TOP3_SHIFT[rem]) + TOP3_TB[rem];
  }

  return 0x100000 + TOP5_TB[once];
}

/** Packed bitmask representation of a 0-5 card Hold'em board for zero-allocation incremental scoring. */
export interface HoldemBoardBits {
  once: number;
  twice: number;
  thrice: number;
  four: number;
  sm0: number;
  sm1: number;
  sm2: number;
  sm3: number;
  sc0: number;
  sc1: number;
  sc2: number;
  sc3: number;
  count: number;
}

/** Convert a Card to its compact 0..51 Hold'em card ID (`((rank-2)<<2)|suit`), or -1 if invalid. */
export function holdemCardId(c: Card): number {
  const r = RANK_VALUES[c.rank];
  const s = SUIT_INDEX[c.suit];
  if (r === undefined || s === undefined) return -1;
  return ((r - 2) << 2) | s;
}

/** Pack `count` integer card IDs (0..51) into a reusable HoldemBoardBits state. */
export function packHoldemBoardBits(
  ids: ArrayLike<number>,
  count: number,
  out?: HoldemBoardBits
): HoldemBoardBits {
  let once = 0;
  let twice = 0;
  let thrice = 0;
  let four = 0;
  let sm0 = 0;
  let sm1 = 0;
  let sm2 = 0;
  let sm3 = 0;
  let sc0 = 0;
  let sc1 = 0;
  let sc2 = 0;
  let sc3 = 0;
  for (let i = 0; i < count; i++) {
    const id = ids[i];
    const bit = 1 << ((id >> 2) + 2);
    four |= thrice & bit;
    thrice |= twice & bit;
    twice |= once & bit;
    once |= bit;
    const s = id & 3;
    if (s === 0) {
      sm0 |= bit;
      sc0++;
    } else if (s === 1) {
      sm1 |= bit;
      sc1++;
    } else if (s === 2) {
      sm2 |= bit;
      sc2++;
    } else {
      sm3 |= bit;
      sc3++;
    }
  }
  if (out) {
    out.once = once;
    out.twice = twice;
    out.thrice = thrice;
    out.four = four;
    out.sm0 = sm0;
    out.sm1 = sm1;
    out.sm2 = sm2;
    out.sm3 = sm3;
    out.sc0 = sc0;
    out.sc1 = sc1;
    out.sc2 = sc2;
    out.sc3 = sc3;
    out.count = count;
    return out;
  }
  return { once, twice, thrice, four, sm0, sm1, sm2, sm3, sc0, sc1, sc2, sc3, count };
}

/** Score a pre-packed board bitmask state (0..5 cards). Bit-identical to scoreHoldemReference. */
export function scoreHoldemFromBoardBits(b: HoldemBoardBits, shortDeck: boolean): number {
  return scoreHoldemBitmasks(
    b.once,
    b.twice,
    b.thrice,
    b.four,
    b.sm0,
    b.sm1,
    b.sm2,
    b.sm3,
    b.sc0,
    b.sc1,
    b.sc2,
    b.sc3,
    shortDeck
  );
}

/** Score a pre-packed board state plus 2 distinct integer card IDs (0..51). Zero allocations. */
export function scoreHoldemPlus2Ids(
  b: HoldemBoardBits,
  id0: number,
  id1: number,
  shortDeck: boolean
): number {
  let once = b.once;
  let twice = b.twice;
  let thrice = b.thrice;
  let four = b.four;
  let sm0 = b.sm0;
  let sm1 = b.sm1;
  let sm2 = b.sm2;
  let sm3 = b.sm3;
  let sc0 = b.sc0;
  let sc1 = b.sc1;
  let sc2 = b.sc2;
  let sc3 = b.sc3;

  const b0 = 1 << ((id0 >> 2) + 2);
  four |= thrice & b0;
  thrice |= twice & b0;
  twice |= once & b0;
  once |= b0;
  const s0 = id0 & 3;
  if (s0 === 0) {
    sm0 |= b0;
    sc0++;
  } else if (s0 === 1) {
    sm1 |= b0;
    sc1++;
  } else if (s0 === 2) {
    sm2 |= b0;
    sc2++;
  } else {
    sm3 |= b0;
    sc3++;
  }

  const b1 = 1 << ((id1 >> 2) + 2);
  four |= thrice & b1;
  thrice |= twice & b1;
  twice |= once & b1;
  once |= b1;
  const s1 = id1 & 3;
  if (s1 === 0) {
    sm0 |= b1;
    sc0++;
  } else if (s1 === 1) {
    sm1 |= b1;
    sc1++;
  } else if (s1 === 2) {
    sm2 |= b1;
    sc2++;
  } else {
    sm3 |= b1;
    sc3++;
  }

  return scoreHoldemBitmasks(
    once,
    twice,
    thrice,
    four,
    sm0,
    sm1,
    sm2,
    sm3,
    sc0,
    sc1,
    sc2,
    sc3,
    shortDeck
  );
}

/** Score a pre-packed 4-card turn board plus 1 river ID and 2 hole IDs (0..51). Zero allocations. */
export function scoreHoldemPlus3Ids(
  b: HoldemBoardBits,
  id0: number,
  id1: number,
  id2: number,
  shortDeck: boolean
): number {
  let once = b.once;
  let twice = b.twice;
  let thrice = b.thrice;
  let four = b.four;
  let sm0 = b.sm0;
  let sm1 = b.sm1;
  let sm2 = b.sm2;
  let sm3 = b.sm3;
  let sc0 = b.sc0;
  let sc1 = b.sc1;
  let sc2 = b.sc2;
  let sc3 = b.sc3;

  const b0 = 1 << ((id0 >> 2) + 2);
  four |= thrice & b0;
  thrice |= twice & b0;
  twice |= once & b0;
  once |= b0;
  const s0 = id0 & 3;
  if (s0 === 0) {
    sm0 |= b0;
    sc0++;
  } else if (s0 === 1) {
    sm1 |= b0;
    sc1++;
  } else if (s0 === 2) {
    sm2 |= b0;
    sc2++;
  } else {
    sm3 |= b0;
    sc3++;
  }

  const b1 = 1 << ((id1 >> 2) + 2);
  four |= thrice & b1;
  thrice |= twice & b1;
  twice |= once & b1;
  once |= b1;
  const s1 = id1 & 3;
  if (s1 === 0) {
    sm0 |= b1;
    sc0++;
  } else if (s1 === 1) {
    sm1 |= b1;
    sc1++;
  } else if (s1 === 2) {
    sm2 |= b1;
    sc2++;
  } else {
    sm3 |= b1;
    sc3++;
  }

  const b2 = 1 << ((id2 >> 2) + 2);
  four |= thrice & b2;
  thrice |= twice & b2;
  twice |= once & b2;
  once |= b2;
  const s2 = id2 & 3;
  if (s2 === 0) {
    sm0 |= b2;
    sc0++;
  } else if (s2 === 1) {
    sm1 |= b2;
    sc1++;
  } else if (s2 === 2) {
    sm2 |= b2;
    sc2++;
  } else {
    sm3 |= b2;
    sc3++;
  }

  return scoreHoldemBitmasks(
    once,
    twice,
    thrice,
    four,
    sm0,
    sm1,
    sm2,
    sm3,
    sc0,
    sc1,
    sc2,
    sc3,
    shortDeck
  );
}

/** Score a pre-packed 3-card flop board plus 2 runout IDs and 2 hole IDs (0..51). Zero allocations. */
export function scoreHoldemPlus4Ids(
  b: HoldemBoardBits,
  id0: number,
  id1: number,
  id2: number,
  id3: number,
  shortDeck: boolean
): number {
  let once = b.once;
  let twice = b.twice;
  let thrice = b.thrice;
  let four = b.four;
  let sm0 = b.sm0;
  let sm1 = b.sm1;
  let sm2 = b.sm2;
  let sm3 = b.sm3;
  let sc0 = b.sc0;
  let sc1 = b.sc1;
  let sc2 = b.sc2;
  let sc3 = b.sc3;

  const b0 = 1 << ((id0 >> 2) + 2);
  four |= thrice & b0;
  thrice |= twice & b0;
  twice |= once & b0;
  once |= b0;
  const s0 = id0 & 3;
  if (s0 === 0) {
    sm0 |= b0;
    sc0++;
  } else if (s0 === 1) {
    sm1 |= b0;
    sc1++;
  } else if (s0 === 2) {
    sm2 |= b0;
    sc2++;
  } else {
    sm3 |= b0;
    sc3++;
  }

  const b1 = 1 << ((id1 >> 2) + 2);
  four |= thrice & b1;
  thrice |= twice & b1;
  twice |= once & b1;
  once |= b1;
  const s1 = id1 & 3;
  if (s1 === 0) {
    sm0 |= b1;
    sc0++;
  } else if (s1 === 1) {
    sm1 |= b1;
    sc1++;
  } else if (s1 === 2) {
    sm2 |= b1;
    sc2++;
  } else {
    sm3 |= b1;
    sc3++;
  }

  const b2 = 1 << ((id2 >> 2) + 2);
  four |= thrice & b2;
  thrice |= twice & b2;
  twice |= once & b2;
  once |= b2;
  const s2 = id2 & 3;
  if (s2 === 0) {
    sm0 |= b2;
    sc0++;
  } else if (s2 === 1) {
    sm1 |= b2;
    sc1++;
  } else if (s2 === 2) {
    sm2 |= b2;
    sc2++;
  } else {
    sm3 |= b2;
    sc3++;
  }

  const b3 = 1 << ((id3 >> 2) + 2);
  four |= thrice & b3;
  thrice |= twice & b3;
  twice |= once & b3;
  once |= b3;
  const s3 = id3 & 3;
  if (s3 === 0) {
    sm0 |= b3;
    sc0++;
  } else if (s3 === 1) {
    sm1 |= b3;
    sc1++;
  } else if (s3 === 2) {
    sm2 |= b3;
    sc2++;
  } else {
    sm3 |= b3;
    sc3++;
  }

  return scoreHoldemBitmasks(
    once,
    twice,
    thrice,
    four,
    sm0,
    sm1,
    sm2,
    sm3,
    sc0,
    sc1,
    sc2,
    sc3,
    shortDeck
  );
}

/**
 * Score any 5-8 card holdem-style hand (best 5 of N). Bigger = better.
 * Encoding: category * 2^20 + 20-bit tiebreak.
 */
/**
 * The allocation-free reference evaluator. Keep this separate from the
 * five-card lookup below: the lookup is generated FROM this implementation at
 * module start, so it cannot silently acquire a different hand ordering.
 *
 * Exported only so the exhaustive equivalence test can compare every legal
 * five-card deal. Production callers should use scoreHoldem.
 */
export function scoreHoldemReference(cards: Card[], count: number, shortDeck: boolean): number {
  evRankCount.fill(0);
  evSuitCount.fill(0);
  evSuitMask.fill(0);
  let rankMask = 0;

  for (let i = 0; i < count; i++) {
    const r = RANK_VALUES[cards[i].rank];
    const s = SUIT_INDEX[cards[i].suit];
    evRankCount[r]++;
    evSuitCount[s]++;
    evSuitMask[s] |= 1 << r;
    rankMask |= 1 << r;
  }

  const CAT_FLUSH = shortDeck ? 7 : 6;
  const CAT_FULLHOUSE = shortDeck ? 6 : 7;

  // Straight flush
  let flushSuit = -1;
  for (let s = 0; s < 4; s++) if (evSuitCount[s] >= 5) flushSuit = s;
  if (flushSuit >= 0) {
    const sfTop = straightTop(evSuitMask[flushSuit], shortDeck);
    if (sfTop > 0) return (sfTop === 14 ? 10 : 9) * 0x100000 + sfTop;
  }

  // Quads
  let quad = 0;
  let trips = 0;
  let trips2 = 0;
  let pairHi = 0;
  let pairLo = 0;
  for (let r = 14; r >= 2; r--) {
    const c = evRankCount[r];
    if (c === 4 && quad === 0) quad = r;
    else if (c === 3) {
      if (trips === 0) trips = r;
      else if (trips2 === 0) trips2 = r;
    } else if (c === 2) {
      if (pairHi === 0) pairHi = r;
      else if (pairLo === 0) pairLo = r;
    }
  }

  if (quad > 0) {
    let kicker = 0;
    for (let r = 14; r >= 2; r--) {
      if (r !== quad && evRankCount[r] > 0) {
        kicker = r;
        break;
      }
    }
    return 8 * 0x100000 + quad * 16 + kicker;
  }

  // Full house (second trips counts as the pair)
  const fhPair = Math.max(pairHi, trips2);
  if (trips > 0 && fhPair > 0) {
    return CAT_FULLHOUSE * 0x100000 + trips * 16 + fhPair;
  }

  // Flush — top 5 ranks of the flush suit
  if (flushSuit >= 0) {
    let tb = 0;
    let found = 0;
    const m = evSuitMask[flushSuit];
    for (let r = 14; r >= 2 && found < 5; r--) {
      if (m & (1 << r)) {
        tb = tb * 16 + r;
        found++;
      }
    }
    return CAT_FLUSH * 0x100000 + tb;
  }

  // Straight
  const st = straightTop(rankMask, shortDeck);
  if (st > 0) return 5 * 0x100000 + st;

  // Trips
  if (trips > 0) {
    let tb = trips;
    let found = 0;
    for (let r = 14; r >= 2 && found < 2; r--) {
      if (r !== trips && evRankCount[r] > 0) {
        tb = tb * 16 + r;
        found++;
      }
    }
    return 4 * 0x100000 + tb;
  }

  // Two pair
  if (pairHi > 0 && pairLo > 0) {
    let kicker = 0;
    for (let r = 14; r >= 2; r--) {
      if (r !== pairHi && r !== pairLo && evRankCount[r] > 0) {
        kicker = r;
        break;
      }
    }
    return 3 * 0x100000 + pairHi * 256 + pairLo * 16 + kicker;
  }

  // One pair
  if (pairHi > 0) {
    let tb = pairHi;
    let found = 0;
    for (let r = 14; r >= 2 && found < 3; r--) {
      if (r !== pairHi && evRankCount[r] > 0) {
        tb = tb * 16 + r;
        found++;
      }
    }
    return 2 * 0x100000 + tb;
  }

  // High card — top 5 ranks
  let tb = 0;
  let found = 0;
  for (let r = 14; r >= 2 && found < 5; r--) {
    if (rankMask & (1 << r)) {
      tb = tb * 16 + r;
      found++;
    }
  }
  return 1 * 0x100000 + tb;
}

/**
 * FIVE CARDS ARE THE HOT PATH (2026-09-07).
 *
 * A production CPU profile put scoreHoldem at 34-54% of the engine's one
 * JavaScript core. Omaha is the reason: every high evaluation enumerates
 * exactly two hole cards and three board cards, so it calls this evaluator
 * tens of thousands of times for ONE horse decision. The generic evaluator
 * above clears three scratch arrays and walks all thirteen ranks on every
 * call even though a five-card rank multiset has only 6,175 legal shapes.
 *
 * The product of one distinct prime per rank uniquely identifies that
 * multiset. Build both rule tables from the reference evaluator once at
 * process start, then a five-card score is five small multiplications, one
 * flush comparison and one bounded Map lookup. Flushes use their own table
 * because suits change the category; normal and Short Deck stay separate
 * because their category order and wheel are different.
 *
 * This changes no poker rule and guesses no score. HorseEval.fiveCardLookup
 * exhaustively compares every 2,598,960 standard-deck five-card deal and every
 * 376,992 Short Deck deal to scoreHoldemReference. Any collision, missing
 * shape, flush-order difference or wheel error fails before publish.
 */
const RANK_PRIME_BY_VALUE = new Int32Array(15);
{
  const primes = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41];
  for (let rank = 2; rank <= 14; rank++) RANK_PRIME_BY_VALUE[rank] = primes[rank - 2];
}

const fiveCardNormal = new Map<number, number>();
const fiveCardShort = new Map<number, number>();
const fiveCardFlushNormal = new Map<number, number>();
const fiveCardFlushShort = new Map<number, number>();

/** Unique prime-product key for exactly five cards. */
function fiveCardRankKey(cards: Card[]): number {
  return (
    RANK_PRIME_BY_VALUE[RANK_VALUES[cards[0].rank]] *
    RANK_PRIME_BY_VALUE[RANK_VALUES[cards[1].rank]] *
    RANK_PRIME_BY_VALUE[RANK_VALUES[cards[2].rank]] *
    RANK_PRIME_BY_VALUE[RANK_VALUES[cards[3].rank]] *
    RANK_PRIME_BY_VALUE[RANK_VALUES[cards[4].rank]]
  );
}

{
  const ranks = RANKS;
  const suits = SUITS;
  const cards: Card[] = new Array(5);

  // Nondecreasing ranks enumerate every multiset once. Five cards of one rank
  // are impossible; every other shape has a legal non-flush suit assignment.
  for (let a = 0; a < ranks.length; a++) {
    for (let b = a; b < ranks.length; b++) {
      for (let c = b; c < ranks.length; c++) {
        for (let d = c; d < ranks.length; d++) {
          for (let e = d; e < ranks.length; e++) {
            if (a === e) continue;
            const ix = [a, b, c, d, e];
            for (let i = 0; i < 5; i++) {
              cards[i] = { rank: ranks[ix[i]], suit: suits[i % suits.length] } as Card;
            }
            const key = fiveCardRankKey(cards);
            fiveCardNormal.set(key, scoreHoldemReference(cards, 5, false));
            fiveCardShort.set(key, scoreHoldemReference(cards, 5, true));

            // A five-card flush cannot repeat a rank.
            if (a < b && b < c && c < d && d < e) {
              for (let i = 0; i < 5; i++) {
                cards[i] = { rank: ranks[ix[i]], suit: 'spades' } as Card;
              }
              fiveCardFlushNormal.set(key, scoreHoldemReference(cards, 5, false));
              fiveCardFlushShort.set(key, scoreHoldemReference(cards, 5, true));
            }
          }
        }
      }
    }
  }
}

/**
 * Score any 5-8 card holdem-style hand (best 5 of N). Bigger = better.
 * Encoding: category * 2^20 + 20-bit tiebreak.
 */
export function scoreHoldem(cards: Card[], count: number, shortDeck: boolean): number {
  if (count === 5 && cards.length >= 5) {
    const key = fiveCardRankKey(cards);
    const flush =
      cards[0].suit === cards[1].suit &&
      cards[0].suit === cards[2].suit &&
      cards[0].suit === cards[3].suit &&
      cards[0].suit === cards[4].suit;
    const score = flush
      ? (shortDeck ? fiveCardFlushShort : fiveCardFlushNormal).get(key)
      : (shortDeck ? fiveCardShort : fiveCardNormal).get(key);
    // Defensive only: legal five-card poker deals are all in the generated
    // tables. Preserve the old behavior for malformed/custom test cards rather
    // than manufacturing a score.
    if (score !== undefined) return score;
    return scoreHoldemReference(cards, count, shortDeck);
  }

  if (count > 9 || count > cards.length) return scoreHoldemReference(cards, count, shortDeck);

  let once = 0;
  let twice = 0;
  let thrice = 0;
  let four = 0;
  let five = 0;
  let sm0 = 0;
  let sm1 = 0;
  let sm2 = 0;
  let sm3 = 0;
  let sc0 = 0;
  let sc1 = 0;
  let sc2 = 0;
  let sc3 = 0;
  for (let i = 0; i < count; i++) {
    const c = cards[i];
    const r = RANK_VALUES[c.rank];
    const s = SUIT_INDEX[c.suit];
    if (r === undefined || s === undefined) return scoreHoldemReference(cards, count, shortDeck);
    const bit = 1 << r;
    five |= four & bit;
    four |= thrice & bit;
    thrice |= twice & bit;
    twice |= once & bit;
    once |= bit;
    if (s === 0) {
      sm0 |= bit;
      sc0++;
    } else if (s === 1) {
      sm1 |= bit;
      sc1++;
    } else if (s === 2) {
      sm2 |= bit;
      sc2++;
    } else {
      sm3 |= bit;
      sc3++;
    }
  }
  if (five !== 0) return scoreHoldemReference(cards, count, shortDeck);
  return scoreHoldemBitmasks(
    once,
    twice,
    thrice,
    four,
    sm0,
    sm1,
    sm2,
    sm3,
    sc0,
    sc1,
    sc2,
    sc3,
    shortDeck
  );
}

// Precomputed index combinations for Omaha evaluation.
const PAIR_COMBOS: Record<number, number[][]> = {};
for (let n = 2; n <= 6; n++) {
  const combos: number[][] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) combos.push([i, j]);
  PAIR_COMBOS[n] = combos;
}
const BOARD_TRIPLES: number[][] = [];
for (let i = 0; i < 5; i++)
  for (let j = i + 1; j < 5; j++) for (let k = j + 1; k < 5; k++) BOARD_TRIPLES.push([i, j, k]);

const omahaScratch: Card[] = new Array(5);

/**
 * OMAHA HIGH ON CARD IDS (2026-11-26, PLO-OWNER lead-7; the range samplers' showdown). A card id is
 * rank value x 4 + suit index (OMAHA_CARD_ID: clubs 0, diamonds 1, hearts 2, spades 3). omahaRunTriples(run) reads
 * the five run-out ids once (the rank masks and the common suit of each of its ten triples); then
 * scoreOmahaHiOfIdsOnRun scores a hand on that run: the same value as scoreOmahaHi on the same cards, every pair of
 * hole cards with every board triple, from masks in place of Card objects. With `stopAbove` finite it returns the
 * first combination worth more than stopAbove (a value still above it), which is all a showdown against a known
 * score needs.
 */
export function omahaCardId(c: Card): number {
  return RANK_VALUES[c.rank] * 4 + omahaScoreSuitIndex(c.suit);
}
const runTripleOnce = new Int32Array(10);
const runTripleTwice = new Int32Array(10);
const runTripleThrice = new Int32Array(10);
const runTripleSuit = new Int32Array(10);
export function omahaRunTriples(run: ArrayLike<number>, start: number): void {
  for (let t = 0; t < 10; t++) {
    const tr = BOARD_TRIPLES[t];
    let once = 0;
    let twice = 0;
    let thrice = 0;
    for (let k = 0; k < 3; k++) {
      const bit = 1 << (run[start + tr[k]] >> 2);
      thrice |= twice & bit;
      twice |= once & bit;
      once |= bit;
    }
    runTripleOnce[t] = once;
    runTripleTwice[t] = twice;
    runTripleThrice[t] = thrice;
    const s0 = run[start + tr[0]] & 3;
    runTripleSuit[t] = (run[start + tr[1]] & 3) === s0 && (run[start + tr[2]] & 3) === s0 ? s0 : -1;
  }
}
export function scoreOmahaHiOfIdsOnRun(
  ids: ArrayLike<number>,
  start: number,
  n: number,
  stopAbove: number
): number {
  const pairs = PAIR_COMBOS[n] || PAIR_COMBOS[4];
  let best = 0;
  for (let p = 0; p < pairs.length; p++) {
    const pair = pairs[p];
    const ia = ids[start + pair[0]];
    const ib = ids[start + pair[1]];
    const bitA = 1 << (ia >> 2);
    const bitB = 1 << (ib >> 2);
    const pairSuit = (ia & 3) === (ib & 3) ? ia & 3 : -2;
    for (let t = 0; t < 10; t++) {
      let once = runTripleOnce[t];
      let twice = runTripleTwice[t];
      let thrice = runTripleThrice[t];
      let four = thrice & bitA;
      thrice |= twice & bitA;
      twice |= once & bitA;
      once |= bitA;
      four |= thrice & bitB;
      thrice |= twice & bitB;
      twice |= once & bitB;
      once |= bitB;
      const sc = fiveCardScoreOfMasks(once, twice, thrice, four, pairSuit === runTripleSuit[t]);
      if (sc > best) {
        best = sc;
        if (best > stopAbove) return best;
      }
    }
  }
  return best;
}

/** Omaha high: exactly 2 hole + 3 board. Bigger = better. */
/**
 * ═══ V35 PINEAPPLE (2026-09-02): THREE CARDS, TWO PLAY ═══════════════════
 *
 * simulateEquity used to score a pineapple hand as hole + board, best five of
 * EIGHT — all three hole cards live to the river. They are not: one is thrown
 * away before the turn, so the truth is the best TWO-card keep, and the
 * eight-card read overstated every three-card combination (a three-card
 * flush draw that "makes" a flush with all three, a 3-card straight draw
 * using all three, trips in the hand plus one on board reading as a boat
 * when only two of the trips can be kept). Measured on the flop, the
 * overstatement ran up to ~8 equity points on exactly the coordinated
 * holdings a pineapple horse most needs to price honestly.
 *
 * Both hero and opponents hold three on the flop and are scored the same way.
 * Three evaluations of seven cards instead of one of eight; only on the one
 * street where three cards are held.
 */
const pineappleScratch: Card[] = new Array(7);
export function scoreBestTwoOfThree(hole: Card[], board: Card[], shortDeck: boolean): number {
  let best = 0;
  const n = board.length;
  for (let k = 0; k < n; k++) pineappleScratch[2 + k] = board[k];
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      pineappleScratch[0] = hole[i];
      pineappleScratch[1] = hole[j];
      const sc = scoreHoldem(pineappleScratch, 2 + n, shortDeck);
      if (sc > best) best = sc;
    }
  }
  return best;
}

/**
 * ═══ V39 NEXT-STREET OUTLOOK (Dan 2026-09-03) ═══════════════════════════
 * "AFTER THEY MAKE A PLAY, THEY SHOULD ALREADY BE STARTING TO THINK ABOUT
 *  WHAT PLAY THEY WILL MAKE IF THEY GET CALLED OR RAISED, OR WHAT ARE 'GOOD
 *  CARDS' OR 'BAD CARDS' ON THE NEXT STREET."
 *
 * Every unseen card, classified for the hand hero holds on the board hero
 * sees: GOOD when it raises hero's made-hand category (a pair, a set, a
 * straight, a flush arriving), SCARE when it brings a third card of a suit
 * hero holds none of, or a fourth to a straight hero does not have, or
 * pairs the board under hero's flush/straight. Everything else is a blank.
 * The bet the horse makes now records this; the next street reads the card
 * that actually came against it (HorseMind street plans).
 *
 * Cost: one category evaluation per unseen card (<= 47), only when a bluff
 * or semi-bluff bet fires — the value hands do not need to know.
 */
export interface NextCardOutlook {
  /** card keys (e.g. "Ah") that improve hero's made hand */
  good: string[];
  /** card keys that put a hand hero does not hold on the board */
  scare: string[];
  /** hero's made category now */
  madeNow: number;
  /** Receipt only (#9351): the PLO8 low-draw and counterfeit outlook graded
   *  this read (hi-lo, hero can make a low) and how many cards it classified. */
  plo8LowRead?: boolean;
  plo8LowCards?: number;
}

export function nextCardOutlook(
  hole: Card[],
  board: Card[],
  vi: VariantInfo,
  quality = true,
  omahaFourStraightScare = false
): NextCardOutlook {
  const out: NextCardOutlook = { good: [], scare: [], madeNow: 0 };
  if (!hole || hole.length < 2 || !board || board.length < 3 || board.length >= 5) return out;
  const known = new Set<string>();
  for (const c of hole) known.add(cardKey(c));
  for (const c of board) known.add(cardKey(c));
  const base = vi.isShortDeck ? SHORT_DECK_CARDS : FULL_DECK;
  const cat = (b: Card[]): number => {
    try {
      const score = vi.isOmaha
        ? scoreOmahaHiPartial(hole, b)
        : hole.length === 3
          ? scoreBestTwoOfThree(hole, b, vi.isShortDeck)
          : scoreHoldem(hole.concat(b), hole.length + b.length, vi.isShortDeck);
      return Math.floor(score / 0x100000);
    } catch {
      return 0;
    }
  };
  out.madeNow = cat(board);
  // suits on board, and which of them hero holds
  const suitN = new Map<string, number>();
  for (const c of board) suitN.set(c.suit, (suitN.get(c.suit) || 0) + 1);
  const heroSuits = new Map<string, number>();
  for (const c of hole) heroSuits.set(c.suit, (heroSuits.get(c.suit) || 0) + 1);
  const rankN = new Map<string, number>();
  for (const c of board) rankN.set(c.rank, (rankN.get(c.rank) || 0) + 1);
  const CAT_STRAIGHT = 5;
  const CAT_FLUSH = vi.isShortDeck ? 7 : 6;
  const heroLowRanks = new Set<number>();
  if (quality && vi.isOmaha && vi.isHiLo) {
    for (const c of hole) {
      const lr = LOW_RANK(RANK_VALUES[c.rank]);
      if (lr <= 8) heroLowRanks.add(lr);
    }
  }
  const heroCanMakeLow = heroLowRanks.size >= 2;
  if (quality && vi.isOmaha && vi.isHiLo && heroCanMakeLow) {
    out.plo8LowRead = true;
    out.plo8LowCards = 0;
  }
  const boardLowPossibleBefore =
    quality && vi.isOmaha && vi.isHiLo ? boardNutLowPartial(board) < Infinity : false;
  const heroHasNutLowBefore =
    heroCanMakeLow &&
    (() => {
      const heroLow = scoreOmahaLowPartial(hole, board);
      return heroLow < Infinity && heroLow === boardNutLowPartial(board);
    })();
  const heroHasNutLowAfter = (b: Card[]): boolean => {
    if (!heroCanMakeLow) return false;
    const heroLow = scoreOmahaLowPartial(hole, b);
    return heroLow < Infinity && heroLow === boardNutLowPartial(b);
  };
  const heroLowDrawCounterfeitedOnComplete = (b: Card[]): boolean => {
    if (!heroCanMakeLow || boardLowPossibleBefore) return false;
    return boardNutLowPartial(b) < Infinity && scoreOmahaLowPartial(hole, b) === Infinity;
  };
  const next: Card[] = board.slice();
  for (const c of base) {
    const k = cardKey(c);
    if (known.has(k)) continue;
    next[board.length] = c;
    const after = cat(next);
    const suitAfter = (suitN.get(c.suit) || 0) + 1;
    const holdsSuit = (heroSuits.get(c.suit) || 0) >= (vi.isOmaha ? 2 : 1);
    // A category improvement cannot clean a third-suit out when hero cannot
    // make that flush. Omaha needs TWO suited hole cards; a lone nut blocker
    // remains a strategic bluff input at the consumer, not a made flush here.
    // Keep quality=false as the original paired-comparison baseline.
    const holdem = quality && !vi.isOmaha && !vi.isShortDeck && hole.length === 2;
    if (
      quality &&
      (holdem || (vi.isOmaha && !vi.isHiLo)) &&
      suitAfter >= 3 &&
      !holdsSuit &&
      after < CAT_FLUSH
    ) {
      out.scare.push(k);
      continue;
    }
    const sharedPair =
      holdem && after <= 3 && !hole.some((h) => h.rank === c.rank) && (rankN.get(c.rank) || 0) > 0;
    if (after > out.madeNow && !sharedPair) {
      if (
        quality &&
        vi.isOmaha &&
        vi.isHiLo &&
        ((heroHasNutLowBefore && !heroHasNutLowAfter(next)) ||
          heroLowDrawCounterfeitedOnComplete(next))
      ) {
        out.scare.push(k);
        out.plo8LowCards = (out.plo8LowCards ?? 0) + 1;
        continue;
      }
      out.good.push(k);
      continue;
    }
    if (quality && vi.isOmaha && vi.isHiLo && heroCanMakeLow) {
      if (
        (heroHasNutLowBefore && !heroHasNutLowAfter(next)) ||
        heroLowDrawCounterfeitedOnComplete(next)
      ) {
        out.scare.push(k);
        out.plo8LowCards = (out.plo8LowCards ?? 0) + 1;
        continue;
      }
      if (!heroHasNutLowBefore && heroHasNutLowAfter(next)) {
        out.good.push(k);
        out.plo8LowCards = (out.plo8LowCards ?? 0) + 1;
        continue;
      }
    }
    // a third (or fourth) of a suit hero holds none of, when hero has no flush
    if (suitAfter >= 3 && !holdsSuit && out.madeNow < CAT_FLUSH) {
      out.scare.push(k);
      continue;
    }
    // The documented four-straight scare was missing from the implementation.
    if ((holdem || (omahaFourStraightScare && vi.isOmaha && !vi.isHiLo)) && after < CAT_STRAIGHT) {
      const ranks = new Set(next.map((card) => RANK_VALUES[card.rank]));
      if (ranks.has(14)) ranks.add(1);
      let connected = false;
      for (let low = 1; low <= 10 && !connected; low++) {
        let count = 0;
        for (let rank = low; rank < low + 5; rank++) if (ranks.has(rank)) count++;
        connected = count >= 4;
      }
      if (connected) {
        out.scare.push(k);
        continue;
      }
    }
    // the board pairs under hero's straight or flush: boats are live
    if ((rankN.get(c.rank) || 0) >= 1 && out.madeNow >= CAT_STRAIGHT && out.madeNow <= CAT_FLUSH) {
      out.scare.push(k);
    }
  }
  return out;
}

// ── Precomputed 5-card board-triple prime & suit cache (Wave 2 #4) ───────────
// For one 5-card trial board, the 10 C(5,3) board triples are invariant across
// hero and every opponent (up to 6 players x 15 hole pairs = 900 five-card
// evaluations in 6-max PLO6!). Precomputing the 10 triple prime products and
// 3-card flush suit indices once per board cuts inner-loop multiplications and
// suit checks ~3x while remaining 100% bit-identical to scoreOmahaHi.
const bTriplePrimes = new Int32Array(10);
const bTripleSuits = new Int8Array(10);
const hCardPrimes = new Int32Array(6);
const hCardSuits = new Int8Array(6);

function populateBoardTripleCache(board: Card[]): void {
  const p0 = RANK_PRIME_BY_VALUE[RANK_VALUES[board[0].rank]];
  const p1 = RANK_PRIME_BY_VALUE[RANK_VALUES[board[1].rank]];
  const p2 = RANK_PRIME_BY_VALUE[RANK_VALUES[board[2].rank]];
  const p3 = RANK_PRIME_BY_VALUE[RANK_VALUES[board[3].rank]];
  const p4 = RANK_PRIME_BY_VALUE[RANK_VALUES[board[4].rank]];
  const s0 = SUIT_INDEX[board[0].suit];
  const s1 = SUIT_INDEX[board[1].suit];
  const s2 = SUIT_INDEX[board[2].suit];
  const s3 = SUIT_INDEX[board[3].suit];
  const s4 = SUIT_INDEX[board[4].suit];
  const bp = [p0, p1, p2, p3, p4];
  const bs = [s0, s1, s2, s3, s4];
  for (let t = 0; t < 10; t++) {
    const tr = BOARD_TRIPLES[t];
    const x = tr[0];
    const y = tr[1];
    const z = tr[2];
    bTriplePrimes[t] = bp[x] * bp[y] * bp[z];
    bTripleSuits[t] = bs[x] === bs[y] && bs[x] === bs[z] ? bs[x] : -1;
  }
}

function scoreOmahaHiCachedBoard(hole: Card[], board: Card[]): number {
  const len = hole.length;
  if (len > 6) return scoreOmahaHi(hole, board);
  for (let i = 0; i < len; i++) {
    hCardPrimes[i] = RANK_PRIME_BY_VALUE[RANK_VALUES[hole[i].rank]];
    hCardSuits[i] = SUIT_INDEX[hole[i].suit];
  }
  const pairs = PAIR_COMBOS[len] || PAIR_COMBOS[4];
  let best = 0;
  for (let p = 0; p < pairs.length; p++) {
    const pair = pairs[p];
    const a = pair[0];
    const b = pair[1];
    const hp = hCardPrimes[a] * hCardPrimes[b];
    const hs = hCardSuits[a] === hCardSuits[b] ? hCardSuits[a] : -1;
    for (let t = 0; t < 10; t++) {
      const key = hp * bTriplePrimes[t];
      const flush = hs >= 0 && hs === bTripleSuits[t];
      const sc = flush ? fiveCardFlushNormal.get(key) : fiveCardNormal.get(key);
      if (sc !== undefined) {
        if (sc > best) best = sc;
      } else {
        const tr = BOARD_TRIPLES[t];
        omahaScratch[0] = hole[a];
        omahaScratch[1] = hole[b];
        omahaScratch[2] = board[tr[0]];
        omahaScratch[3] = board[tr[1]];
        omahaScratch[4] = board[tr[2]];
        const fb = scoreFiveCards(omahaScratch);
        if (fb > best) best = fb;
      }
    }
  }
  return best;
}

/**
 * OMAHA HIGH ON ONE FIVE-CARD BOARD, MANY HOLDINGS (2026-12-02, PLO-OWNER lead-13 lane cost). The board-triple
 * prime/suit precomputation of scoreOmahaHiCachedBoard for a board of three to five cards (the board triples of
 * scoreOmahaHiPartial), held by the scorer itself (not the shared module cache), so a sampler scores the hero and every drawn holding on a runout with one precomputation, no allocation per runout, and
 * no other caller able to disturb it between calls. `setBoard` takes a board of three to five cards; `score` scores a holding;
 * `scorePairs` scores a holding from its precomputed pair keys (omahaHiPairKeys), reading the hole cards only on a
 * table miss. Bit-identical to scoreOmahaHiPartial (and scoreOmahaHi on five cards): same pairs, same triples, the
 * exact five-card score tables with scoreFiveCards as their fallback); a holding of more than six cards falls back to
 * scoreOmahaHi. Law: anOmahaHiFiveBoardScorerIsBitIdentical.law.test.ts (its users: omahaBigDrawContinues).
 */
export interface OmahaHiBoardScorer {
  setBoard(board: Card[]): void;
  score(hole: Card[]): number;
  scorePairs(primes: Int32Array, suits: Int8Array, at: number, hole: Card[]): number;
}

/** A holding's pair keys for OmahaHiBoardScorer.scorePairs: C(n,2) prime products and pair suits (-1 offsuit). */
export function omahaHiPairKeys(
  hole: Card[],
  primes: Int32Array,
  suits: Int8Array,
  at: number
): number {
  const pairs = PAIR_COMBOS[hole.length] || PAIR_COMBOS[4];
  for (let p = 0; p < pairs.length; p++) {
    const a = hole[pairs[p][0]];
    const b = hole[pairs[p][1]];
    primes[at + p] =
      RANK_PRIME_BY_VALUE[RANK_VALUES[a.rank]] * RANK_PRIME_BY_VALUE[RANK_VALUES[b.rank]];
    suits[at + p] = SUIT_INDEX[a.suit] === SUIT_INDEX[b.suit] ? SUIT_INDEX[a.suit] : -1;
  }
  return pairs.length;
}

export function createOmahaHiBoardScorer(): OmahaHiBoardScorer {
  const tp = new Int32Array(10);
  const ts = new Int8Array(10);
  const hp6 = new Int32Array(15);
  const hs6 = new Int8Array(15);
  let board: Card[] = [];
  let triples: number[][] | null = null;
  let nt = 0;
  const scratch: Card[] = [];
  const pairsOf = (hole: Card[]): number[][] => PAIR_COMBOS[hole.length] || PAIR_COMBOS[4];
  const scorePairs = (primes: Int32Array, suits: Int8Array, at: number, hole: Card[]): number => {
    const pairs = pairsOf(hole);
    let best = 0;
    for (let p = 0; p < pairs.length; p++) {
      const hp = primes[at + p];
      const hs = suits[at + p];
      for (let t = 0; t < nt; t++) {
        const key = hp * tp[t];
        const sc = hs >= 0 && hs === ts[t] ? fiveCardFlushNormal.get(key) : fiveCardNormal.get(key);
        if (sc !== undefined) {
          if (sc > best) best = sc;
        } else {
          const tr = triples![t];
          scratch[0] = hole[pairs[p][0]];
          scratch[1] = hole[pairs[p][1]];
          scratch[2] = board[tr[0]];
          scratch[3] = board[tr[1]];
          scratch[4] = board[tr[2]];
          const fb = scoreFiveCards(scratch);
          if (fb > best) best = fb;
        }
      }
    }
    return best;
  };
  return {
    setBoard(b: Card[]): void {
      board = b;
      triples = TRIPLES_BY_LEN[b.length] ?? null;
      nt = triples ? triples.length : 0;
      for (let t = 0; t < nt; t++) {
        const tr = triples![t];
        const x = b[tr[0]];
        const y = b[tr[1]];
        const z = b[tr[2]];
        tp[t] =
          RANK_PRIME_BY_VALUE[RANK_VALUES[x.rank]] *
          RANK_PRIME_BY_VALUE[RANK_VALUES[y.rank]] *
          RANK_PRIME_BY_VALUE[RANK_VALUES[z.rank]];
        const sx = SUIT_INDEX[x.suit];
        ts[t] = sx === SUIT_INDEX[y.suit] && sx === SUIT_INDEX[z.suit] ? sx : -1;
      }
    },
    score(hole: Card[]): number {
      if (hole.length > 6 || !triples) return scoreOmahaHiPartial(hole, board);
      omahaHiPairKeys(hole, hp6, hs6, 0);
      return scorePairs(hp6, hs6, 0, hole);
    },
    scorePairs(primes: Int32Array, suits: Int8Array, at: number, hole: Card[]): number {
      if (hole.length > 6 || !triples) return scoreOmahaHiPartial(hole, board);
      return scorePairs(primes, suits, at, hole);
    },
  };
}

export function scoreOmahaHi(hole: Card[], board: Card[]): number {
  const pairs = PAIR_COMBOS[hole.length] || PAIR_COMBOS[4];
  let best = 0;
  for (const [a, b] of pairs) {
    omahaScratch[0] = hole[a];
    omahaScratch[1] = hole[b];
    for (const [x, y, z] of BOARD_TRIPLES) {
      omahaScratch[2] = board[x];
      omahaScratch[3] = board[y];
      omahaScratch[4] = board[z];
      const s = scoreFiveCards(omahaScratch);
      if (s > best) best = s;
    }
  }
  return best;
}

// V4 (2026-07-23): board triples for PARTIAL boards (flop/turn) so the made-hand
// classifier can score Omaha hands before the river. The hot MC path still uses
// the precomputed 5-card BOARD_TRIPLES above.
const TRIPLES_BY_LEN: Record<number, number[][]> = { 5: BOARD_TRIPLES };
for (const len of [3, 4]) {
  const t: number[][] = [];
  for (let i = 0; i < len; i++)
    for (let j = i + 1; j < len; j++) for (let k = j + 1; k < len; k++) t.push([i, j, k]);
  TRIPLES_BY_LEN[len] = t;
}

/** Omaha high on a 3-5 card board (2 hole + 3 board). Bigger = better. */
export function scoreOmahaHiPartial(hole: Card[], board: Card[]): number {
  const triples = TRIPLES_BY_LEN[board.length];
  if (!triples) return 0;
  const pairs = PAIR_COMBOS[hole.length] || PAIR_COMBOS[4];
  let best = 0;
  for (const [a, b] of pairs) {
    omahaScratch[0] = hole[a];
    omahaScratch[1] = hole[b];
    for (const [x, y, z] of triples) {
      omahaScratch[2] = board[x];
      omahaScratch[3] = board[y];
      omahaScratch[4] = board[z];
      const s = scoreFiveCards(omahaScratch);
      if (s > best) best = s;
    }
  }
  return best;
}

const LOW_RANK = (r: number): number => (r === 14 ? 1 : r);

/**
 * Omaha 8-or-better low: exactly 2 hole + 3 board, five DISTINCT ranks all <= 8
 * (ace plays low). Returns an encoded value where SMALLER = better, or
 * Infinity when no qualifying low exists.
 */
export function scoreOmahaLow(hole: Card[], board: Card[]): number {
  const pairs = PAIR_COMBOS[hole.length] || PAIR_COMBOS[4];
  let best = Infinity;
  for (const [a, b] of pairs) {
    const h1 = LOW_RANK(RANK_VALUES[hole[a].rank]);
    const h2 = LOW_RANK(RANK_VALUES[hole[b].rank]);
    if (h1 > 8 || h2 > 8 || h1 === h2) continue;
    for (const [x, y, z] of BOARD_TRIPLES) {
      const b1 = LOW_RANK(RANK_VALUES[board[x].rank]);
      const b2 = LOW_RANK(RANK_VALUES[board[y].rank]);
      const b3 = LOW_RANK(RANK_VALUES[board[z].rank]);
      if (b1 > 8 || b2 > 8 || b3 > 8) continue;
      // All five must be distinct
      const mask = (1 << h1) | (1 << h2) | (1 << b1) | (1 << b2) | (1 << b3);
      let bits = mask;
      let cnt = 0;
      while (bits) {
        bits &= bits - 1;
        cnt++;
      }
      if (cnt !== 5) continue;
      // Encode highest-card-first — lexicographic compare, smaller = better low
      let v = 0;
      for (let r = 8; r >= 1; r--) {
        if (mask & (1 << r)) v = v * 16 + r;
      }
      if (v < best) best = v;
    }
  }
  return best;
}

/**
 * Omaha 8-or-better low on a 3–5 card partial board (2 hole + 3 board, five
 * distinct ranks <= 8). Smaller = better low; Infinity when no low qualifies.
 */
export function scoreOmahaLowPartial(hole: Card[], board: Card[]): number {
  const triples = TRIPLES_BY_LEN[board.length];
  if (!triples) return Infinity;
  const pairs = PAIR_COMBOS[hole.length] || PAIR_COMBOS[4];
  let best = Infinity;
  for (const [a, b] of pairs) {
    const h1 = LOW_RANK(RANK_VALUES[hole[a].rank]);
    const h2 = LOW_RANK(RANK_VALUES[hole[b].rank]);
    if (h1 > 8 || h2 > 8 || h1 === h2) continue;
    for (const [x, y, z] of triples) {
      const b1 = LOW_RANK(RANK_VALUES[board[x].rank]);
      const b2 = LOW_RANK(RANK_VALUES[board[y].rank]);
      const b3 = LOW_RANK(RANK_VALUES[board[z].rank]);
      if (b1 > 8 || b2 > 8 || b3 > 8) continue;
      const mask = (1 << h1) | (1 << h2) | (1 << b1) | (1 << b2) | (1 << b3);
      let bits = mask;
      let cnt = 0;
      while (bits) {
        bits &= bits - 1;
        cnt++;
      }
      if (cnt !== 5) continue;
      let v = 0;
      for (let r = 8; r >= 1; r--) {
        if (mask & (1 << r)) v = v * 16 + r;
      }
      if (v < best) best = v;
    }
  }
  return best;
}

/**
 * Best possible 8-or-better low achievable by ANY two hole cards on a 3–5 card
 * board (smaller = better; Infinity if fewer than 3 distinct low ranks on board).
 */
export function boardNutLowPartial(board: Card[]): number {
  const triples = TRIPLES_BY_LEN[board.length];
  if (!triples) return Infinity;
  let best = Infinity;
  for (const [x, y, z] of triples) {
    const b1 = LOW_RANK(RANK_VALUES[board[x].rank]);
    const b2 = LOW_RANK(RANK_VALUES[board[y].rank]);
    const b3 = LOW_RANK(RANK_VALUES[board[z].rank]);
    if (b1 > 8 || b2 > 8 || b3 > 8) continue;
    const bMask = (1 << b1) | (1 << b2) | (1 << b3);
    let bBits = bMask;
    let bCnt = 0;
    while (bBits) {
      bBits &= bBits - 1;
      bCnt++;
    }
    if (bCnt !== 3) continue;
    let mask = bMask;
    let added = 0;
    for (let r = 1; r <= 8 && added < 2; r++) {
      if ((mask & (1 << r)) === 0) {
        mask |= 1 << r;
        added++;
      }
    }
    if (added < 2) continue;
    let v = 0;
    for (let r = 8; r >= 1; r--) {
      if (mask & (1 << r)) v = v * 16 + r;
    }
    if (v < best) best = v;
  }
  return best;
}

// ═══════════════════════════════════════════════════════════════════════════════
// V8 OMAHA DRAW QUALITY — nut draws vs dominated draws, wraps
// ═══════════════════════════════════════════════════════════════════════════════

export interface OmahaDrawInfo {
  /** flush draw holding the highest suited rank that is not already on board */
  nutFlushDraw: boolean;
  /** flush draw that is NOT to the nuts — the classic PLO trap hand */
  dominatedFlushDraw: boolean;
  /** deck cards that improve hero to a straight or straight flush */
  straightOuts: number;
  /** 9+ raw straight outs, which may still be dominated or dirty. */
  bigWrap: boolean;
  /** Straight completions to the nut straight on unpaired, non-flush boards. */
  nutStraightOuts: number;
  /** V16 plo8: one card from the NUT LOW with A-2 live in hand */
  nutLowDraw: boolean;
  /** Nut flush/low draw, or 9+ usable nut-straight completions. */
  nutty: boolean;
  /** Receipt only (#8220): the nut flush draw was read against a board that
   *  holds the suit's ace, so a lower suited rank is the live nut draw. */
  boardBlockedNutFlushDraw?: boolean;
}

const NO_DRAW_INFO: OmahaDrawInfo = {
  nutFlushDraw: false,
  dominatedFlushDraw: false,
  straightOuts: 0,
  nutStraightOuts: 0,
  bigWrap: false,
  nutLowDraw: false,
  nutty: false,
  boardBlockedNutFlushDraw: false,
};

/**
 * Classify hero's Omaha draws on a 3-4 card board. The engine's biggest
 * historical PLO leak was treating every flush draw alike — pros punish
 * dominated flush draws relentlessly. Straight outs are counted by direct
 * enumeration (each unseen card, does it make hero a straight or better
 * straight-family hand). Called lazily and only in the semi-bluff decision
 * band, so the enumeration cost never touches value-hand decisions.
 */
export function omahaDrawQuality(
  hole: Card[],
  board: Card[],
  /** V16 plo8: also grade the NUT-LOW draw — the hi-lo half the old grader
   *  was blind to. */
  isHiLo: boolean = false
): OmahaDrawInfo {
  if (!hole || hole.length < 4 || !board || board.length < 3 || board.length > 4) {
    return NO_DRAW_INFO;
  }
  try {
    // Flush draws: a suit with exactly 2 on board and 2+ in hand (Omaha
    // requires exactly two hole cards to play).
    const suitOnBoard = new Map<string, number>();
    for (const c of board) suitOnBoard.set(c.suit, (suitOnBoard.get(c.suit) || 0) + 1);
    let nutFlushDraw = false;
    let dominatedFlushDraw = false;
    let boardBlockedNutFlushDraw = false;
    for (const [suit, n] of suitOnBoard) {
      if (n !== 2) continue;
      const heroSuited = hole.filter((c) => c.suit === suit);
      if (heroSuited.length >= 2) {
        // Board cards cannot be held by an opponent. In particular Q-high
        // is the nut draw on A-K of the suit, just as K-high is on A-x.
        const boardRanks = new Set(board.filter((c) => c.suit === suit).map((c) => c.rank));
        const highestLive = [...RANKS].reverse().find((rank) => !boardRanks.has(rank));
        if (heroSuited.some((c) => c.rank === highestLive)) {
          nutFlushDraw = true;
          if (highestLive !== 'A') boardBlockedNutFlushDraw = true;
        } else dominatedFlushDraw = true;
      }
    }

    // Straight outs by enumeration (straight family only: 5, 9, 10 — flushes
    // and boats are tracked separately and would double-count otherwise).
    let straightOuts = 0;
    let nutStraightOuts = 0;
    const cur = scoreOmahaHiPartial(hole, board);
    if (Math.floor(cur / 0x100000) < 5) {
      const used = new Set<string>();
      for (const c of hole) used.add(cardKey(c));
      for (const c of board) used.add(cardKey(c));
      const extended = [...board, board[0]]; // placeholder slot, replaced below
      for (const c of FULL_DECK) {
        if (used.has(cardKey(c))) continue;
        extended[extended.length - 1] = c;
        const cat = Math.floor(scoreOmahaHiPartial(hole, extended) / 0x100000);
        if (cat === 5 || cat >= 9) straightOuts++;
        // Raw wrap size is not nut quality: a higher straight, a flush or a
        // full house can beat the completion. Reuse the exact-two-hole
        // straight authority; no opponent holdings or additional draws.
        if (cat === 5 && new Set(extended.map((card) => card.rank)).size === extended.length) {
          const status = omahaNutStatus(hole, extended);
          if (status.straightIsNut && !status.flushPossible) nutStraightOuts++;
        }
      }
    }

    const bigWrap = straightOuts >= 9;

    // V16 plo8: a NUT-LOW draw (the two lowest un-boarded low ranks in hand,
    // two distinct low board cards, one more low card needed) is half the pot
    // with the best possible low — including A-3 when 2 is on board or 2-3
    // when A is on board! On a flop, bare A-2 without 3/4 counterfeit protection
    // requires at least nut-flush or straight backup before counting as nutty.
    let nutLowDraw = false;
    if (isHiLo) {
      const lowRank = (r: number): number => (r === 14 ? 1 : r);
      const boardLows = new Set<number>();
      for (const c of board) {
        const lr = lowRank(RANK_VALUES[c.rank]);
        if (lr <= 8) boardLows.add(lr);
      }
      const holeRanks = new Set<number>();
      for (const c of hole) holeRanks.add(lowRank(RANK_VALUES[c.rank]));
      if (boardLows.size === 2) {
        let lowestUnboarded1 = 0;
        let lowestUnboarded2 = 0;
        for (let lr = 1; lr <= 8; lr++) {
          if (boardLows.has(lr)) continue;
          if (lowestUnboarded1 === 0) lowestUnboarded1 = lr;
          else if (lowestUnboarded2 === 0) {
            lowestUnboarded2 = lr;
            break;
          }
        }
        if (
          lowestUnboarded1 > 0 &&
          lowestUnboarded2 > 0 &&
          holeRanks.has(lowestUnboarded1) &&
          holeRanks.has(lowestUnboarded2)
        ) {
          nutLowDraw = true;
        }
      }
    }

    return {
      nutFlushDraw,
      dominatedFlushDraw,
      straightOuts,
      nutStraightOuts,
      bigWrap,
      nutLowDraw,
      nutty: nutFlushDraw || nutStraightOuts >= 9 || nutLowDraw,
      boardBlockedNutFlushDraw,
    };
  } catch {
    return NO_DRAW_INFO;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// V15 OMAHA MADE-HAND NUT STATUS (Dan 2026-08-26)
// ═══════════════════════════════════════════════════════════════════════════════
//
// The made-hand classifier stops at CATEGORY: a 9-high flush and the nut flush
// are both "6". In Omaha that distinction is most of the game — when a bet gets
// raised on a three-flush board, the raiser has a flush too, and the only
// question that matters is WHOSE IS BIGGER. This answers it directly:
// for a made flush, how many ranks of the flush suit that beat hero's best
// suited hole card are still live (not on the board, not in hero's hand); for
// a made straight, whether any two hole cards could make a bigger one on this
// board. Cheap (no simulation), called lazily only for cat 5/6 Omaha hands.

export interface OmahaNutStatus {
  /** made category from scoreOmahaHiPartial (0 when unknown) */
  category: number;
  /** made flush only: count of LIVE ranks in the flush suit above hero's best
   *  suited hole card. 0 = nut flush; 1 = second nut; 2+ = dominated. */
  higherFlushRanks: number;
  /** made straight only: no two hole cards make a bigger straight here */
  straightIsNut: boolean;
  /** three or more of one suit on the board, so SOMEBODY can hold a flush.
   *  Omaha plays exactly two hole cards, so three of a suit on the board is
   *  the threshold - the same bar the NLH status uses. */
  flushPossible: boolean;
}

const NO_NUT_STATUS: OmahaNutStatus = {
  category: 0,
  higherFlushRanks: 0,
  straightIsNut: true,
  flushPossible: false,
};

export function omahaNutStatus(hole: Card[], board: Card[]): OmahaNutStatus {
  if (!hole || hole.length < 2 || !board || board.length < 3) return NO_NUT_STATUS;
  try {
    const score = scoreOmahaHiPartial(hole, board);
    const cat = Math.floor(score / 0x100000);
    const out: OmahaNutStatus = {
      category: cat,
      higherFlushRanks: 0,
      straightIsNut: true,
      flushPossible: false,
    };
    // Computed for every category, not just the branch that reads it: a field
    // named flushPossible that is only true sometimes is a field that lies.
    const boardSuitCounts = new Map<string, number>();
    for (const c of board) boardSuitCounts.set(c.suit, (boardSuitCounts.get(c.suit) ?? 0) + 1);
    for (const n of boardSuitCounts.values()) if (n >= 3) out.flushPossible = true;

    if (cat === 6) {
      // The flush suit: >= 3 on the board (Omaha uses exactly 3 board cards)
      // where hero holds >= 2 (exactly 2 hole cards must play).
      for (const suit of SUITS) {
        const onBoard = board.filter((c) => c.suit === suit);
        if (onBoard.length < 3) continue;
        const heroSuited = hole.filter((c) => c.suit === suit);
        if (heroSuited.length < 2) continue;
        let heroTop = 0;
        for (const c of heroSuited) heroTop = Math.max(heroTop, RANK_VALUES[c.rank]);
        const seen = new Set<number>();
        for (const c of onBoard) seen.add(RANK_VALUES[c.rank]);
        for (const c of heroSuited) seen.add(RANK_VALUES[c.rank]);
        let higher = 0;
        for (let r = heroTop + 1; r <= 14; r++) if (!seen.has(r)) higher++;
        out.higherFlushRanks = higher;
        break;
      }
    } else if (cat === 5) {
      // Best straight ANY two hole cards could make: a 5-rank window holding
      // at least 3 distinct board ranks is fillable (the opponent supplies
      // the at-most-2 missing ranks from their hole).
      const boardRankSet = new Set<number>();
      for (const c of board) boardRankSet.add(RANK_VALUES[c.rank]);
      const heroTop = score & 0xfffff;
      let bestTop = 0;
      for (let top = 14; top >= 5 && bestTop === 0; top--) {
        let onBoard = 0;
        for (let k = 0; k < 5; k++) {
          const r = top - k === 1 ? 14 : top - k; // wheel: the 5-high straight uses the ace
          if (boardRankSet.has(r)) onBoard++;
        }
        if (onBoard >= 3) bestTop = top;
      }
      out.straightIsNut = bestTop <= heroTop;
    }
    return out;
  } catch {
    return NO_NUT_STATUS;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// V21 NLH MADE-HAND NUT STATUS (Dan 2026-08-27, Phase 2)
// ═══════════════════════════════════════════════════════════════════════════════
//
// The Omaha nut status above answered "whose flush is bigger" and it killed the
// small-flush stack-offs. NLH had NOTHING equivalent, and the review table
// showed exactly what that costs: a T7 straight four-bet into a three-club
// board, a sixes-full re-raising on JJ66x into any jack, trips escalating a
// river war. Category numbers are blind to "hands that beat mine are ON this
// board". This answers the three questions that decide NLH river wars:
// is a flush possible over my straight, is a bigger straight live, and is my
// full house the BOTTOM boat. Cheap (no simulation), computed lazily.

/**
 * V15 BOATS (2026-09-28): how many opponent holdings beat hero's full house.
 *
 * Until this, every Omaha full house was nut-class (`cat >= 7`), whatever the
 * board. The 2026-09-27 audit found two horses RE-RAISING a river raise with
 * an under-full: sevens full of kings on 7c3c7d7s8s (any seven is quads) and
 * tens full of deuces on Tc2hAh2cQh (AA, QQ and 22 all beat it). Replayed
 * through decide(), both raised or jammed 73-74% of the time.
 *
 * Omaha plays exactly two hole cards and three board cards, so this walks
 * every two-RANK holding an opponent could have (honouring cards already
 * seen) against every three-card board subset, and counts the holdings whose
 * best quads or full house is strictly above hero's, as bigger boats and as
 * quads. Suits are ignored: boats and quads do not use them, and straight
 * flushes are out of scope. Both counts are 0 when hero holds the nut boat or
 * holds no boat at all.
 */
export interface OmahaBoatsAbove {
  /** two-rank opponent holdings whose best hand is a BIGGER full house */
  boats: number;
  /** two-rank opponent holdings that make quads */
  quads: number;
}

const NO_BOATS_ABOVE: OmahaBoatsAbove = { boats: 0, quads: 0 };

/**
 * A full house is dominated when any bigger boat is live, or when quads are
 * reachable by more than one holding. A boat beaten only by one exact pocket
 * pair making quads (aces full on 9-9-x, beaten by 99 alone) is still the
 * effective nuts: nearly every boat on a paired board has that one holding
 * against it, and treating it as dominated would neuter every boat.
 */
export function omahaBoatDominated(b: OmahaBoatsAbove): boolean {
  return b.boats > 0 || b.quads >= 2;
}

export function omahaBoatsAbove(hole: Card[], board: Card[]): OmahaBoatsAbove {
  const position = omahaBoatPosition(hole, board);
  return position ? { boats: position.boats, quads: position.quads } : NO_BOATS_ABOVE;
}

/** Physically reachable two-rank holdings, not range equity or a value verdict.
 * A singleton boat rank has lowerBoats === 0: it is not automatically a
 * non-bottom value hand merely because no higher full house exists. */
export interface OmahaBoatPosition extends OmahaBoatsAbove {
  lowerBoats: number;
}

export function omahaBoatPosition(hole: Card[], board: Card[]): OmahaBoatPosition | null {
  if (!hole || hole.length < 2 || !board || board.length < 3) return null;
  const R = (cd: Card) => RANK_VALUES[cd.rank];
  // A five-rank hand's boat/quads strength; 0 when it is neither.
  const strength = (ranks: number[]): number => {
    const n = new Map<number, number>();
    for (const r of ranks) n.set(r, (n.get(r) || 0) + 1);
    let four = 0;
    let three = 0;
    let two = 0;
    let kicker = 0;
    for (const [r, k] of n) {
      if (k === 4) four = r;
      else if (k === 3) three = Math.max(three, r);
      else if (k === 2) two = Math.max(two, r);
      else kicker = Math.max(kicker, r);
    }
    if (four) return 2_000_000 + four * 100 + kicker;
    if (three && two) return 1_000_000 + three * 100 + two;
    return 0;
  };
  const boardRanks = board.map(R);
  const triples: number[][] = [];
  for (let i = 0; i < boardRanks.length; i++)
    for (let j = i + 1; j < boardRanks.length; j++)
      for (let k = j + 1; k < boardRanks.length; k++)
        triples.push([boardRanks[i], boardRanks[j], boardRanks[k]]);
  const best = (a: number, b: number): number => {
    let top = 0;
    for (const t of triples) top = Math.max(top, strength([a, b, ...t]));
    return top;
  };
  let hero = 0;
  const holeRanks = hole.map(R);
  for (let i = 0; i < holeRanks.length; i++)
    for (let j = i + 1; j < holeRanks.length; j++)
      hero = Math.max(hero, best(holeRanks[i], holeRanks[j]));
  if (hero < 1_000_000 || hero >= 2_000_000) return null; // not a full house
  const seen = new Map<number, number>();
  for (const r of holeRanks.concat(boardRanks)) seen.set(r, (seen.get(r) || 0) + 1);
  const live = (r: number) => 4 - (seen.get(r) || 0);
  const out: OmahaBoatPosition = { boats: 0, quads: 0, lowerBoats: 0 };
  for (let a = 2; a <= 14; a++) {
    for (let b = a; b <= 14; b++) {
      if (a === b ? live(a) < 2 : live(a) < 1 || live(b) < 1) continue;
      const opp = best(a, b);
      if (opp >= 1_000_000 && opp < hero) out.lowerBoats++;
      if (opp <= hero) continue;
      if (opp >= 2_000_000) out.quads++;
      else out.boats++;
    }
  }
  return out;
}

export interface NlhNutStatus {
  /** made category of hero's best five (0 = unknown) */
  cat: number;
  /** the board carries three or more of one suit — a flush is possible */
  flushPossible: boolean;
  /** four or more of one suit on the board — every single card of the suit plays */
  fourFlushBoard: boolean;
  /** hero makes a flush: rank of hero's best card of the flush suit (0 = none) */
  heroFlushHigh: number;
  /** made flush only: LIVE ranks of the flush suit above hero's best. 0 = nut flush. */
  higherFlushRanks: number;
  /** hero's straight top rank (0 = no straight) */
  heroStraightTop: number;
  /** highest straight top ANY two opponent cards could complete on this board */
  maxStraightTop: number;
  /** hero's full house is dominated by a ONE-CARD boat: a board pair of higher
   *  rank than hero's trips exists, so any single card of that rank beats hero */
  underfull: boolean;
}

const NO_NLH_NUT_STATUS: NlhNutStatus = {
  cat: 0,
  flushPossible: false,
  fourFlushBoard: false,
  heroFlushHigh: 0,
  higherFlushRanks: 0,
  heroStraightTop: 0,
  maxStraightTop: 0,
  underfull: false,
};

export function nlhNutStatus(hole: Card[], board: Card[], shortDeck: boolean): NlhNutStatus {
  if (!hole || hole.length < 2 || !board || board.length < 3) return NO_NLH_NUT_STATUS;
  try {
    const all = hole.concat(board);
    const score = scoreHoldem(all, all.length, shortDeck);
    const cat = Math.floor(score / 0x100000);
    const out: NlhNutStatus = { ...NO_NLH_NUT_STATUS, cat };

    // Flush geography.
    const suitCount = new Map<string, number>();
    for (const c of board) suitCount.set(c.suit, (suitCount.get(c.suit) || 0) + 1);
    let flushSuit: string | null = null;
    let flushSuitN = 0;
    for (const [s, n] of suitCount) {
      if (n >= 3 && n > flushSuitN) {
        flushSuit = s;
        flushSuitN = n;
      }
    }
    if (flushSuit) {
      out.flushPossible = true;
      out.fourFlushBoard = flushSuitN >= 4;
      const heroSuited = hole.filter((c) => c.suit === flushSuit);
      // NLH plays any five: board 3 needs two suited hole cards, board 4+ one.
      const heroMakesFlush = heroSuited.length >= Math.max(1, 5 - flushSuitN);
      // V28 AUDIT FIX (2026-08-29): on a MONOTONE FIVE-CARD board a hero with
      // ZERO cards of the suit plays the board flush — scoreHoldem says cat 6,
      // but this block skipped him, leaving higherFlushRanks at its default 0,
      // which every consumer reads as "NUT flush". A hand that can do no
      // better than chop was classified undominated and left the stack-off
      // path open. Playing the board means EVERY live rank above the board's
      // lowest flush card beats hero.
      if (flushSuitN === 5 && heroSuited.length === 0) {
        const boardRanks = board
          .filter((c) => c.suit === flushSuit)
          .map((c) => RANK_VALUES[c.rank]);
        const boardLow = Math.min(...boardRanks);
        const seen = new Set<number>(boardRanks);
        let higher = 0;
        const floor = shortDeck ? 6 : 2;
        for (let r = floor; r <= 14; r++) {
          if (!seen.has(r) && r > boardLow) higher++;
        }
        out.heroFlushHigh = boardLow;
        out.higherFlushRanks = Math.max(1, higher);
      } else if (heroMakesFlush && heroSuited.length > 0) {
        let heroTop = 0;
        for (const c of heroSuited) heroTop = Math.max(heroTop, RANK_VALUES[c.rank]);
        out.heroFlushHigh = heroTop;
        const seen = new Set<number>();
        for (const c of board) if (c.suit === flushSuit) seen.add(RANK_VALUES[c.rank]);
        for (const c of heroSuited) seen.add(RANK_VALUES[c.rank]);
        let higher = 0;
        for (let r = heroTop + 1; r <= 14; r++) if (!seen.has(r)) higher++;
        // V28: a dead short-deck "correction" deleted here. It looped
        // r = heroTop+1 .. min(5,14), but in short deck heroTop >= 6 always,
        // so the body never executed — and the counting loop above starts at
        // heroTop+1 walking UP, so ranks 2-5 could never be counted anyway.
        // A correction that looks live and is not is a trap for the next
        // editor; the upward walk is already short-deck-safe by construction.
        out.higherFlushRanks = higher;
      }
    }

    // Straight geography: hero's top, and the best top any 2 cards complete.
    let comboMask = 0;
    let boardMask = 0;
    for (const c of board) boardMask |= 1 << RANK_VALUES[c.rank];
    comboMask = boardMask;
    for (const c of hole) comboMask |= 1 << RANK_VALUES[c.rank];
    out.heroStraightTop = straightTop(comboMask, shortDeck);
    const lowRank = shortDeck ? 6 : 2;
    for (let top = 14; top >= lowRank + 3; top--) {
      let onBoard = 0;
      for (let k = 0; k < 5; k++) {
        let r = top - k;
        if (r === lowRank - 1) r = 14; // the wheel uses the ace low
        if (r < lowRank - 1) break;
        if ((boardMask & (1 << r)) !== 0) onBoard++;
      }
      if (onBoard >= 3) {
        out.maxStraightTop = top;
        break;
      }
    }

    // Underfull: hero boat whose trips rank sits under a board pair.
    if (cat === 7 || (shortDeck && cat === 6)) {
      // hero's boat trips rank = top 4 bits of the tiebreak by construction is
      // fragile across encodings — recompute from counts instead.
      const count = new Map<number, number>();
      for (const c of all) {
        const r = RANK_VALUES[c.rank];
        count.set(r, (count.get(r) || 0) + 1);
      }
      let tripsRank = 0;
      for (const [r, n] of count) if (n >= 3 && r > tripsRank) tripsRank = r;
      if (tripsRank > 0) {
        const boardCount = new Map<number, number>();
        for (const c of board) {
          const r = RANK_VALUES[c.rank];
          boardCount.set(r, (boardCount.get(r) || 0) + 1);
        }
        for (const [r, n] of boardCount) {
          if (n >= 2 && r > tripsRank) {
            out.underfull = true;
            break;
          }
        }
      }
    }
    return out;
  } catch {
    return NO_NLH_NUT_STATUS;
  }
}

/**
 * V15: cheap Omaha board-contact test for the MC sampler — no hand scoring.
 * Pair-or-better contact (a hole rank on the board, or a pocket pair), a
 * two-card flush holding in a two-suited/monotone board suit, or two hole
 * cards coordinating with the board's straight window.
 */
export function omahaConnectsBoard(hole: Card[], board: Card[]): boolean {
  const boardRanks = new Set<number>();
  for (const c of board) boardRanks.add(RANK_VALUES[c.rank]);
  const holeRankCount = new Map<number, number>();
  for (const c of hole) {
    const r = RANK_VALUES[c.rank];
    if (boardRanks.has(r)) return true; // paired the board
    holeRankCount.set(r, (holeRankCount.get(r) || 0) + 1);
  }
  for (const n of holeRankCount.values()) if (n >= 2) return true; // pocket pair
  // Flush contact: board suit with >= 2 and two suited hole cards.
  const boardSuit = new Map<string, number>();
  for (const c of board) boardSuit.set(c.suit, (boardSuit.get(c.suit) || 0) + 1);
  for (const [suit, n] of boardSuit) {
    if (n >= 2 && hole.filter((c) => c.suit === suit).length >= 2) return true;
  }
  // Straight-ish contact: two distinct hole ranks each within 2 of a board rank.
  let near = 0;
  for (const r of holeRankCount.keys()) {
    for (const b of boardRanks) {
      if (Math.abs(r - b) <= 2) {
        near++;
        break;
      }
    }
  }
  return near >= 2;
}

// ═══════════════════════════════════════════════════════════════════════════════
// MONTE CARLO EQUITY — variant-aware, opponent-count-aware, draw-aware
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * V8 hi-lo decomposition of a plo8 equity estimate. Filled by simulateEquity
 * when passed as `splitOut` so the caller can tell a SCOOP (whole pot both
 * ways) from a nut-low-only hand that is about to be QUARTERED — the single
 * most important strategic distinction in O8.
 */
export interface HiLoSplit {
  /** average share of the HI half (or the whole pot when no low qualifies) */
  hi: number;
  /** average share of the LO half */
  lo: number;
  /** fraction of runouts where hero took the ENTIRE pot */
  scoop: number;
  /** fraction of runouts where hero took a quarter or less (but not zero) */
  quarter: number;
}

/**
 * V12 BOARD-CONDITIONED SAMPLING (2026-08-22): per-opponent postflop read.
 * `aggrW` is the summed street-narrowing weight of their postflop aggression
 * (0 = never bet); `checked` counts postflop streets where they showed no
 * aggression despite acting. Aggressors get sampled toward hands that
 * CONNECT with the current board; passive lines get their monsters
 * down-sampled (a capped range stays capped).
 */
export interface OppPostflopRead {
  aggrW: number;
  checked: number;
  /** V16: fired a big (>= 20bb) bet on the newest street — sampled toward
   *  two-pair-plus contact, not just any contact. */
  bigBet?: boolean;
  /** V40: postflop streets on which this opponent bet or raised (1 = a
   *  single bet, 3 = a triple barrel). The Omaha sampler's tier is built
   *  from this and lastFrac, not from the capped aggrW. */
  streets?: number;
  /** V40: the newest street's bet or raise as a fraction of the pot it
   *  went into (1 = a pot-sized bet). */
  lastFrac?: number;
  /** V40: this opponent RAISED on the newest street (over a bet). */
  raised?: boolean;
  /** omahaBigBetIsPotShare (opt-in, HorseLogic): the newest wager is on the
   * turn or river and under 70 percent of the pot it went into, so the Omaha
   * aggressor tier does not count the 20 big blind mark (`bigBet`) for it.
   * Only omahaAggressorTier reads this; `bigBet` itself is left as it was
   * for every other consumer. */
  tierByPotShare?: boolean;
  /** omahaBigBetSizeIsPriced (default OFF, HorseOmahaBigBetSizeIsPriced):
   * continuous priced aggressor value-share (`pStrong` in `[0.50, 0.94]`) from
   * pot share and lifetime public HUD, replacing the 20 BB / 0.70 step cliff. */
  pricedBetStrength?: number;
  /** V56 qualification arm: sample the declared made-hand stratum directly
   * instead of treating a bounded rejection miss as a value hand. */
  strictPressureRange?: boolean;
  /** Fixed limit (SPEC-FL-01, opt-in; HorseFixedLimitWagerRead.ts): this
   * opponent made a full fixed-limit wager on the river. The size reads
   * cannot see it (a fixed bet is never 0.7 pot or 20 big blinds), so the
   * samplers take their largest-bet setting from this mark instead. */
  fullBet?: boolean;
  /** Fixed limit (SPEC-FL-01): the pot cannot split on this board (no low is
   * possible), so the exact pressure stratum may be drawn in a hi-lo game. */
  highOnlyBoard?: boolean;
  /** V62: the newest postflop street on which this opponent bet or raised. */
  lastStage?: 'flop' | 'turn' | 'river';
  /** V62 (Hold'em, attached by HorseLogic on the river only): this opponent
   * wagered on the river, so their sampled hand is kept with the likelihood
   * a river bettor holds it at that size - value always, a worse made hand
   * by how often it is bet for value, air by a bluff share. */
  riverPolar?: boolean;
  /** V66 (Hold'em, attached by HorseLogic on the flop and turn only): this
   * opponent RAISED over the hero's own wager this street, so their sampled
   * hand is drawn from the raise stratum (V66_RAISE_BLUFF_SHARE /
   * V66_RAISE_VALUE_MIX) instead of the any-contact read. */
  raisePolar66?: boolean;
  /** V67 (Hold'em, attached by HorseLogic on the river only): this opponent
   * RAISED over the hero's own river wager, so their sampled hand is drawn
   * from the river raise stratum (V67_RIVER_RAISE_BLUFF_SHARE /
   * V67_RIVER_RAISE_VALUE_MIX) instead of the any-contact read. */
  raisePolar67?: boolean;
  /** STYLE READ #4b (2026-11-14): this turn or river raiser is sampled from
   * the value-raise stratum (STYLE_VALUE_RAISE_*). Set only on the second,
   * blended estimate of HorseLogic's value-raise arm, together with
   * raisePolar66 (turn) or raisePolar67 (river). Absent: V66 / V67 exactly. */
  raiseValueHeavy?: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════════
// V66 FLOP/TURN RAISE STRATUM (2026-10-31)
// ═══════════════════════════════════════════════════════════════════════════════
//
// The contact sampler asks whether a flop or turn aggressor CONNECTS with the
// board, and a raise over a bet was read exactly like a bet: ninety percent
// any pair or draw, ten percent air. Measured over 7 days of NLH review hands
// (12% sample, |net| >= 20bb), a horse that bet the flop and called the raise
// with top pair won 43%, with an under pair 22%, with air 13%; on the turn
// top pair won 40-44%. Against "any pair" those hands read 70-87%. A raise
// over a bet is value-heavy: two pair or better most of the time, a strong
// top pair some of the time, a bluff or a semi-bluff a fifth of the time.
// The prior is independent of the hero's hand, as the raiser cannot see it.
/** Bluff (or semi-bluff) share of a raise over a bet, by street: a flop
 * raise still carries the draws, a turn raise with one card to come is
 * nearer pure value (measured top pair won 43% against the flop raise and
 * 40% against the turn raise). Index 0 = flop, 1 = turn. */
export const V66_RAISE_BLUFF_SHARE = [0.2, 0.15] as const;
/** Value sub-strata shares for a raise over a bet, by street (flop, turn):
 * [two pair+, top pair/overpair, weaker pair]. */
export const V66_RAISE_VALUE_MIX = [
  [0.55, 0.35, 0.1],
  [0.65, 0.3, 0.05],
] as const;

/** V67 (2026-10-31): bluff share of a raise over hero's own RIVER wager.
 * With no card to come a raise is value or a pure bluff; measured over 7
 * days of NLH review hands (12% sample, |net| >= 20bb) one-pair calls of it
 * won 11.9% in cash (n=226) and 19.2% in tournaments (n=125), and 0-5% when
 * the raise was under 0.7 pot (cash n=90). */
export const V67_RIVER_RAISE_BLUFF_SHARE = 0.1;
/** V67: value sub-strata of a river raise: [two pair+, top pair/overpair,
 * weaker pair]. */
export const V67_RIVER_RAISE_VALUE_MIX = [0.75, 0.22, 0.03] as const;

/** V67: draw the target stratum for one river raiser sample (0 = bluff,
 * else the value class 1..3). Exported for the test. */
export function v67RiverRaiseTargetClass(r1: number, r2: number): 0 | 1 | 2 | 3 {
  if (r1 < V67_RIVER_RAISE_BLUFF_SHARE) return 0;
  const mix = V67_RIVER_RAISE_VALUE_MIX;
  if (r2 < mix[0]) return 3;
  if (r2 < mix[0] + mix[1]) return 2;
  return 1;
}

/** Draw the target stratum for one flop/turn raiser sample: 0 = bluff, else
 * the value class (1..3). `r1`/`r2` are uniform draws. Exported for the test. */
export function v66RaiseTargetClass(street: 0 | 1, r1: number, r2: number): 0 | 1 | 2 | 3 {
  if (r1 < V66_RAISE_BLUFF_SHARE[street]) return 0;
  const mix = V66_RAISE_VALUE_MIX[street];
  if (r2 < mix[0]) return 3;
  if (r2 < mix[0] + mix[1]) return 2;
  return 1;
}

/** STYLE READ #4b (2026-11-14): the raise stratum of a credibly passive
 * raiser, by street (turn, river): the bluff share and the two-pair-or-better
 * share of value. A passive player who raises over a bet on the turn or river
 * holds two pair or better nearly always. The flop has no such stratum.
 * CALIBRATE: chosen from one reviewed hand and its enumeration, not yet
 * validated in a league. */
export const STYLE_VALUE_RAISE_BLUFF_SHARE = [0.03, 0.03] as const;
export const STYLE_VALUE_RAISE_STRONG_SHARE = [0.92, 0.95] as const;

/** STYLE READ #4b: the target stratum of one value-raise sample (0 = bluff,
 * else the value class 1..3). `street` 0 = turn, 1 = river. Same two uniform
 * draws as the strata it stands in for. Exported for the test. */
export function styleValueRaiseTargetClass(street: 0 | 1, r1: number, r2: number): 0 | 1 | 2 | 3 {
  if (r1 < STYLE_VALUE_RAISE_BLUFF_SHARE[street]) return 0;
  const strong = STYLE_VALUE_RAISE_STRONG_SHARE[street];
  if (r2 < strong) return 3;
  const base = street === 1 ? V67_RIVER_RAISE_VALUE_MIX : V66_RAISE_VALUE_MIX[1];
  if (r2 < strong + (1 - strong) * (base[1] / (base[1] + base[2]))) return 2;
  return 1;
}

// ═══════════════════════════════════════════════════════════════════════════════
// V62 RIVER BETTOR POLARITY (2026-10-30)
// ═══════════════════════════════════════════════════════════════════════════════
//
// The V12/V16 contact sampler asks whether a river bettor's hand CONNECTS
// with the board; the river asks a different question - whether they would
// BET that hand. A middle pair or a weak top pair is contact, but a river
// bettor rarely holds one at half a pot or more: a river wager is value that
// expects to be paid or a bluff, and the bigger the wager the more polar the
// range. Pricing a one-pair call against "any pair" (and, on a dry board,
// against the band's large mass of air that never bets) credited the horse
// with equity against hands that check behind, which is the measured Hold'em
// leak: one-pair river calls won 14-22% against prices demanding 20-40%.
//
// The model draws the river bettor's hand by STRATUM, not by keep factor on
// whatever the band happens to contain: a target composition is
// board-independent wherever the board permits it, which is how the leak
// was measured (aggregated over every board). First the sample is declared
// a BLUFF with the size class's bluff share (measured on this pool: one-pair
// calls won 17-18% under a quarter pot, 21-22% at a quarter to a half, 14%
// at a half to a full pot - a human river bettor here bluffs less than the
// balanced 20-33%; the shares below sit a little above the measurement so a
// credible mix is still called down). Otherwise it is a VALUE draw from one
// of three sub-strata whose shares shift with the size: two pair or better
// dominates a large wager, top pair / an overpair is bet for value mostly at
// small and medium sizes, a weaker pair is a merged small bet and almost
// never a large one. A river RAISE uses the largest class. Each stratum is
// rejection-sampled inside the band with bounded tries; late tries accept
// the nearest class (any pair for a value draw) so a board that cannot make
// the target still yields a made hand, never a random one. The prior is
// independent of the hero's hand, as the bettor cannot see it.
export const V62_BLUFF_SHARE = [0.25, 0.22, 0.18] as const;
/** Value sub-strata shares by size class: [two pair+, top pair/overpair, weaker pair]. */
export const V62_VALUE_MIX = [
  [0.35, 0.45, 0.2],
  [0.55, 0.38, 0.07],
  [0.75, 0.22, 0.03],
] as const;

export function v62SizeClass(read: OppPostflopRead): 0 | 1 | 2 {
  if (read.raised) return 2;
  const frac = read.lastFrac ?? (read.bigBet ? 1 : 0.5);
  if (read.bigBet || frac >= 0.7) return 2;
  if (frac >= 0.4) return 1;
  return 0;
}

/** Made-hand class of a sampled river hand: 3 = two pair or better made by
 * the hole cards, 2 = top pair or an overpair, 1 = a weaker pair, 0 = no
 * pair. Exported for the test. */
export function v62ValueClass(oppCards: Card[], board: Card[], shortDeck: boolean): 0 | 1 | 2 | 3 {
  const cat = connectsBoard(oppCards, board, shortDeck);
  if (cat >= 3) return 3;
  if (cat !== 2) return 0;
  let topRank = 0;
  for (const c of board) topRank = Math.max(topRank, RANK_VALUES[c.rank]);
  const pocket = oppCards.length === 2 && oppCards[0].rank === oppCards[1].rank;
  const pairsTop = oppCards.some((c) => RANK_VALUES[c.rank] === topRank);
  const overpair = pocket && RANK_VALUES[oppCards[0].rank] > topRank;
  return pairsTop || overpair ? 2 : 1;
}

/** V62 river-bettor class with the board's own pair taken out (2026-11-06).
 * v62ValueClass reads "two pair or better made by the hole cards" off the
 * made category, so on a PAIRED board every hand that pairs one hole card
 * (K K 9 7 2 with 9x makes kings and nines) lands in the two-pair-plus
 * stratum, the top-pair and weaker-pair strata are empty there, and every
 * V62 value draw on a paired board samples the whole one-private-pair
 * population as if it were two pair or better. That over-weights the
 * bettor's weakest made hands exactly where V62 is supposed to model a
 * value-heavy river bet. Here a two pair that is one board pair plus ONE
 * private pair is classed as that private pair (top pair / an overpair 2,
 * weaker 1); trips or better, two private pairs, and a hole-made two pair
 * on an unpaired board stay 3. Used only for the V62 river-bettor draw;
 * V66 / V67 keep v62ValueClass unchanged. */
export function v62RiverBettorClass(
  oppCards: Card[],
  board: Card[],
  shortDeck: boolean
): 0 | 1 | 2 | 3 {
  const cls = v62ValueClass(oppCards, board, shortDeck);
  if (cls !== 3 || oppCards.length !== 2) return cls;
  const all = oppCards.concat(board);
  const cat = Math.floor(scoreHoldem(all, all.length, shortDeck) / 0x100000);
  if (cat !== 3) return 3;
  const counts = new Map<string, number>();
  let topRank = 0;
  for (const c of board) {
    counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
    topRank = Math.max(topRank, RANK_VALUES[c.rank]);
  }
  let boardPaired = false;
  for (const n of counts.values()) if (n >= 2) boardPaired = true;
  if (!boardPaired) return 3;
  const pocket = oppCards[0].rank === oppCards[1].rank;
  let privateRank = 0;
  if (pocket) {
    privateRank = RANK_VALUES[oppCards[0].rank];
  } else {
    let pairing = 0;
    for (const c of oppCards) {
      if (counts.get(c.rank) === 1) {
        pairing++;
        privateRank = Math.max(privateRank, RANK_VALUES[c.rank]);
      }
    }
    if (pairing >= 2) return 3;
    if (pairing === 0) return 3;
  }
  return privateRank >= topRank ? 2 : 1;
}

/** Draw the target stratum for one river-bettor sample: 0 = bluff, else the
 * value class (1..3). `r1`/`r2` are uniform draws. Exported for the test. */
export function v62TargetClass(sizeClass: 0 | 1 | 2, r1: number, r2: number): 0 | 1 | 2 | 3 {
  if (r1 < V62_BLUFF_SHARE[sizeClass]) return 0;
  const mix = V62_VALUE_MIX[sizeClass];
  if (r2 < mix[0]) return 3;
  if (r2 < mix[0] + mix[1]) return 2;
  return 1;
}

/** Per-decision index of a river bettor's band: the combo-table indices of
 * every two-card hand inside the band that is still possible given the hero's
 * cards, the board and known dead cards, bucketed by v62ValueClass. Built
 * once per simulateEquity call, so the stratum is drawn exactly instead of
 * by bounded rejection (a band that holds few two-pair hands on this board
 * still yields two pair when the target asks for it). */
export type V62StratumIndex = [number[], number[], number[], number[]];

const v62BoardRankCounts = new Uint8Array(15);

export function buildV62StratumIndex(
  band: [number, number] | null,
  board: Card[],
  excluded: readonly Card[],
  shortDeck: boolean,
  classify: (oppCards: Card[], board: Card[], shortDeck: boolean) => 0 | 1 | 2 | 3 = v62ValueClass
): V62StratumIndex {
  const tbl = comboTable(shortDeck);
  const lo = band ? lowerBound(tbl.scores, band[0]) : 0;
  const hi = band ? lowerBound(tbl.scores, band[1] + 1e-12) : tbl.scores.length;
  const dead = new Uint8Array(64);
  for (const c of excluded) {
    const id = holdemCardId(c);
    if (id >= 0) dead[id] = 1;
  }
  const boardIds = new Uint8Array(board.length);
  let boardValid = true;
  let boardTopRank = 0;
  v62BoardRankCounts.fill(0);
  let boardPaired = false;
  for (let i = 0; i < board.length; i++) {
    const id = holdemCardId(board[i]);
    if (id < 0) {
      boardValid = false;
      break;
    }
    dead[id] = 1;
    boardIds[i] = id;
    const r = (id >> 2) + 2;
    if (r > boardTopRank) boardTopRank = r;
    const rc = ++v62BoardRankCounts[r];
    if (rc >= 2) boardPaired = true;
  }
  const out: V62StratumIndex = [[], [], [], []];
  const isValueCls = classify === v62ValueClass;
  const isRiverBettorCls = classify === v62RiverBettorClass;
  if (boardValid && (isValueCls || isRiverBettorCls)) {
    const bBits = packHoldemBoardBits(boardIds, board.length);
    const bScore = board.length > 0 ? scoreHoldemFromBoardBits(bBits, shortDeck) : 0;
    const bCat = Math.floor(bScore / 0x100000);
    const id1 = tbl.id1;
    const id2 = tbl.id2;
    for (let idx = lo; idx < hi; idx++) {
      const a = id1[idx];
      const b = id2[idx];
      if (dead[a] || dead[b]) continue;
      const madeScore = scoreHoldemPlus2Ids(bBits, a, b, shortDeck);
      const conn = connectsBoard2IdsScored(
        a,
        b,
        bBits,
        madeScore,
        bScore,
        bCat,
        board.length,
        shortDeck
      );
      let cls: 0 | 1 | 2 | 3;
      const ra = (a >> 2) + 2;
      const rb = (b >> 2) + 2;
      const pocket = ra === rb;
      if (conn >= 3) {
        cls = 3;
      } else if (conn !== 2) {
        cls = 0;
      } else {
        cls = ra === boardTopRank || rb === boardTopRank || (pocket && ra > boardTopRank) ? 2 : 1;
      }
      if (isRiverBettorCls && cls === 3 && boardPaired) {
        const rawCat = Math.floor(madeScore / 0x100000);
        if (rawCat === 3) {
          let privateRank = 0;
          if (pocket) {
            privateRank = ra;
            cls = privateRank >= boardTopRank ? 2 : 1;
          } else {
            let pairing = 0;
            if (v62BoardRankCounts[ra] === 1) {
              pairing++;
              privateRank = ra;
            }
            if (v62BoardRankCounts[rb] === 1) {
              pairing++;
              if (rb > privateRank) privateRank = rb;
            }
            if (pairing === 1) {
              cls = privateRank >= boardTopRank ? 2 : 1;
            }
          }
        }
      }
      out[cls].push(idx);
    }
    return out;
  }
  for (let idx = lo; idx < hi; idx++) {
    const a = tbl.c1[idx];
    const b = tbl.c2[idx];
    if (dead[tbl.id1[idx]] || dead[tbl.id2[idx]]) continue;
    out[classify([a, b], board, shortDeck)].push(idx);
  }
  return out;
}

/** Nearest-class order for a target: the exact stratum first, then the
 * closest made class (a value target never falls to air while any pair is
 * available). */
export const V62_FALLBACK: ReadonlyArray<ReadonlyArray<0 | 1 | 2 | 3>> = [
  [0, 1],
  [1, 2, 3],
  [2, 3, 1],
  [3, 2, 1],
];

function placeV62Combo(
  deck: Card[],
  windowStart: number,
  n: number,
  index: V62StratumIndex,
  target: 0 | 1 | 2 | 3,
  shortDeck: boolean
): boolean {
  const tbl = comboTable(shortDeck);
  const id1 = tbl.id1;
  const id2 = tbl.id2;
  cardAvail.fill(0);
  for (let i = windowStart; i < n; i++) cardAvail[cardId(deck[i])] = 1;
  for (const cls of V62_FALLBACK[target]) {
    const list = index[cls];
    if (list.length === 0) continue;
    for (let attempt = 0; attempt < 12; attempt++) {
      const idx = list[Math.floor(fastRandom() * list.length)];
      if (!cardAvail[id1[idx]] || !cardAvail[id2[idx]]) continue;
      const a = tbl.c1[idx];
      const b = tbl.c2[idx];
      for (let k = 0; k < 2; k++) {
        const want = k === 0 ? a : b;
        const slot = windowStart + k;
        if (deck[slot] === want) continue;
        for (let j = slot; j < n; j++) {
          if (deck[j] === want) {
            const tmp = deck[slot];
            deck[slot] = deck[j];
            deck[j] = tmp;
            break;
          }
        }
      }
      return true;
    }
  }
  return false;
}

/** O(1) deckIds/deckPos placement for V62/V66/V67 stratum draws. Bit-identical permutation & RNG. */
function placeV62ComboFast(
  deckIds: Uint8Array,
  deckPos: Int8Array,
  windowStart: number,
  tbl: ComboTable,
  index: V62StratumIndex,
  target: 0 | 1 | 2 | 3
): boolean {
  const id1 = tbl.id1;
  const id2 = tbl.id2;
  const fallback = V62_FALLBACK[target];
  for (let f = 0; f < fallback.length; f++) {
    const list = index[fallback[f]];
    const len = list.length;
    if (len === 0) continue;
    for (let attempt = 0; attempt < 12; attempt++) {
      const idx = list[Math.floor(fastRandom() * len)];
      const a = id1[idx];
      const b = id2[idx];
      if (deckPos[a] < windowStart || deckPos[b] < windowStart) continue;
      const posA = deckPos[a];
      if (posA !== windowStart) {
        const prev0 = deckIds[windowStart];
        deckIds[windowStart] = a;
        deckIds[posA] = prev0;
        deckPos[a] = windowStart;
        deckPos[prev0] = posA;
      }
      const slot1 = windowStart + 1;
      const posB = deckPos[b];
      if (posB !== slot1) {
        const prev1 = deckIds[slot1];
        deckIds[slot1] = b;
        deckIds[posB] = prev1;
        deckPos[b] = slot1;
        deckPos[prev1] = posB;
      }
      return true;
    }
  }
  return false;
}

// ═══════════════════════════════════════════════════════════════════════════════
// V40 OMAHA MADE-HAND CLASS (Dan 2026-09-04)
// ═══════════════════════════════════════════════════════════════════════════════
//
// "HORSES ARE PLAYING PLO4, PLO5, PLO6 AND PLO8 LIKE IT'S HOLDEM. This horse
//  check-called a pot sized bet on the flop, turn and river with naked aces."
//
// The made-hand category says "two pair". Omaha says WHICH two pair, on WHAT
// board, and that answer is most of the decision: aces-up on a paired board
// is one pair against a range that bet three streets; bottom two on an
// unpaired connected board is a bluff-catcher; top set on a rainbow
// unconnected board is the nuts. This classifier is cheap (no simulation,
// no enumeration) and serves both the calling side (the V40 pressure cap in
// HorseLogic) and the betting side (small ball with non-nut hands).
export type OmahaMadeClass =
  | 'air'
  | 'pair'
  | 'board2p' // two pair where one pair IS the board's pair: really one pair
  | 'low2p' // two pair below the board's top rank
  | 'top2p' // top two pair on an unpaired board
  | 'weaktrips' // trips via the board's pair (one hole card)
  | 'set' // pocket pair matched a board card
  | 'strong'; // straight or better: V15 owns the nut question there

export interface OmahaMadeInfo {
  cls: OmahaMadeClass;
  category: number;
  boardPaired: boolean;
  /** three board cards fit inside a five-rank window (a straight is live) */
  straightPossible: boolean;
  /** three or more board cards of one suit (a flush is live) */
  flushPossible: boolean;
  /** hero holds a pocket pair, or two hole ranks pair the board: the class is
   *  "weak" for this board — a made hand that a pot-sized line beats. */
  weak: boolean;
}

const NO_MADE_INFO: OmahaMadeInfo = {
  cls: 'air',
  category: 0,
  boardPaired: false,
  straightPossible: false,
  flushPossible: false,
  weak: true,
};

/** Board texture flags shared by the classifier and the sampler tier. */
export function omahaBoardShape(board: Card[]): {
  paired: boolean;
  straightPossible: boolean;
  flushPossible: boolean;
} {
  const rankN = new Map<number, number>();
  const suitN = new Map<string, number>();
  for (const c of board) {
    const r = RANK_VALUES[c.rank];
    rankN.set(r, (rankN.get(r) || 0) + 1);
    suitN.set(c.suit, (suitN.get(c.suit) || 0) + 1);
  }
  let paired = false;
  for (const n of rankN.values()) if (n >= 2) paired = true;
  let flushPossible = false;
  for (const n of suitN.values()) if (n >= 3) flushPossible = true;
  // Straight: any three distinct board ranks inside a five-rank window,
  // the ace counting low as well.
  const ranks = Array.from(rankN.keys());
  if (ranks.includes(14)) ranks.push(1);
  ranks.sort((a, b) => a - b);
  let straightPossible = false;
  for (let i = 0; i + 2 < ranks.length && !straightPossible; i++) {
    if (ranks[i + 2] - ranks[i] <= 4) straightPossible = true;
  }
  return { paired, straightPossible, flushPossible };
}

export function omahaMadeClass(hole: Card[], board: Card[], category?: number): OmahaMadeInfo {
  if (!hole || hole.length < 2 || !board || board.length < 3) return NO_MADE_INFO;
  try {
    const cat =
      category != null && category > 0
        ? category
        : Math.floor(scoreOmahaHiPartial(hole, board) / 0x100000);
    const shape = omahaBoardShape(board);
    const base = {
      category: cat,
      boardPaired: shape.paired,
      straightPossible: shape.straightPossible,
      flushPossible: shape.flushPossible,
    };
    if (cat >= 5) return { ...base, cls: 'strong', weak: false };
    if (cat <= 1) return { ...base, cls: 'air', weak: true };
    if (cat === 2) return { ...base, cls: 'pair', weak: true };

    const boardRankN = new Map<number, number>();
    for (const c of board) {
      const r = RANK_VALUES[c.rank];
      boardRankN.set(r, (boardRankN.get(r) || 0) + 1);
    }
    const boardRanks = Array.from(boardRankN.keys()).sort((a, b) => b - a);
    const holeRankN = new Map<number, number>();
    for (const c of hole) {
      const r = RANK_VALUES[c.rank];
      holeRankN.set(r, (holeRankN.get(r) || 0) + 1);
    }
    // Hole ranks that pair the board, highest first.
    const matched = boardRanks.filter((r) => holeRankN.has(r));
    const pocketPairs = Array.from(holeRankN.entries())
      .filter(([, n]) => n >= 2)
      .map(([r]) => r);

    if (cat === 4) {
      // A set: a pocket pair whose rank is on the board (once).
      const set = pocketPairs.some((r) => boardRankN.get(r) === 1);
      if (set) {
        return {
          ...base,
          cls: 'set',
          weak: shape.straightPossible || shape.flushPossible,
        };
      }
      return { ...base, cls: 'weaktrips', weak: true };
    }

    // cat === 3, two pair.
    if (shape.paired) {
      // On a paired board, two pair means the board pair plus ONE pair of
      // hero's own (a pocket pair, or one card that hit) unless two hole
      // ranks pair two DIFFERENT unpaired board ranks.
      const unpairedMatches = matched.filter((r) => boardRankN.get(r) === 1);
      if (unpairedMatches.length < 2) return { ...base, cls: 'board2p', weak: true };
    }
    // Unpaired board (or two live matches on a paired one): is it TOP two?
    const liveBoard = boardRanks.filter((r) => boardRankN.get(r) === 1);
    const top2 = liveBoard.slice(0, 2);
    const isTop = top2.length === 2 && top2.every((r) => holeRankN.has(r));
    if (isTop) {
      // Top two on a paired board is still two pair against trips and
      // boats: weak. On an unpaired board it is weak only where a straight
      // or flush is live.
      return {
        ...base,
        cls: 'top2p',
        weak: shape.paired || shape.straightPossible || shape.flushPossible,
      };
    }
    return { ...base, cls: 'low2p', weak: true };
  } catch {
    return NO_MADE_INFO;
  }
}

/**
 * V40 OMAHA AGGRESSOR TIER. Which made category a sampled opponent hand must
 * reach for the sampler to accept it, given how hard this opponent has been
 * betting. Tier 1 is a single ordinary bet, tier 2 a pot-sized bet or a
 * second barrel, tier 3 a triple barrel, a raise, or a big second barrel.
 *
 * Pot-limit Omaha is a game of the nuts. A pot-sized third barrel on a
 * paired board is a full house or trips, not "something that connects" -
 * omahaConnectsBoard accepts virtually any six-card hand on any board (a
 * hole rank pairing the board, any pocket pair, two suited cards, two ranks
 * near the board) and so an aggressor was still sampled from his preflop
 * band. That is the single equity lie behind every naked-aces call-down.
 */
export function omahaAggressorTier(read: OppPostflopRead): number {
  const streets = read.streets ?? (read.aggrW > 0 ? 1 : 0);
  if (streets <= 0 && !read.raised) return 0;
  const frac = read.lastFrac ?? (read.bigBet ? 1 : 0.5);
  let tier = 1;
  // omahaBigBetIsPotShare (opt-in): the 20 big blind mark does not tier a
  // turn or river wager the decision marked as under 70 percent of the pot.
  if (frac >= 0.7 || (read.bigBet && read.tierByPotShare !== true) || read.fullBet === true) tier++;
  if (streets >= 2) tier++;
  if (streets >= 3 || read.raised) tier++;
  return Math.min(3, tier);
}

/**
 * The made category a tiered aggressor's sampled hand must reach on this
 * board. Before the river a strong draw substitutes for it, but only on top
 * of a made hand of at least `drawMinCat` (tier 3 wants two pair plus the
 * draw, not a bare wrap). `pStrong` is the share of the range that is
 * value at all; the rest is left as bluffs.
 */
export function omahaTierRequirement(
  tier: number,
  boardLen: number,
  shape: { paired: boolean; straightPossible: boolean; flushPossible: boolean },
  holeCount = 4
): { minCat: number; drawMinCat: number; pStrong: number } {
  const river = boardLen >= 5;
  const noDraw = 99;
  const extraCardTightening = holeCount >= 6 ? 0.05 : holeCount === 5 ? 0.03 : 0;
  if (tier <= 1) {
    return {
      minCat: holeCount >= 6 && shape.paired ? 3 : 2,
      drawMinCat: river ? noDraw : 1,
      pStrong: Math.min(0.92, 0.7 + extraCardTightening),
    };
  }
  if (tier === 2) {
    if (river) {
      const baseCat = shape.paired
        ? holeCount >= 6
          ? 7
          : 4
        : holeCount >= 6 && shape.flushPossible
          ? 5
          : 3;
      return {
        minCat: baseCat,
        drawMinCat: noDraw,
        pStrong: Math.min(0.92, 0.78 + extraCardTightening),
      };
    }
    return {
      minCat: holeCount >= 6 && shape.paired ? 4 : 3,
      drawMinCat: 2,
      pStrong: Math.min(0.9, 0.75 + extraCardTightening),
    };
  }
  // tier 3
  if (river) {
    const minCat = shape.paired
      ? holeCount >= 5
        ? 7
        : 4
      : shape.straightPossible || shape.flushPossible
        ? holeCount >= 6 && shape.flushPossible
          ? 6
          : 5
        : holeCount >= 6
          ? 4
          : 3;
    return { minCat, drawMinCat: noDraw, pStrong: Math.min(0.94, 0.85 + extraCardTightening) };
  }
  return {
    minCat: shape.paired
      ? 4
      : holeCount >= 6 && (shape.flushPossible || shape.straightPossible)
        ? 4
        : 3,
    drawMinCat: 3,
    pStrong: Math.min(0.92, 0.8 + extraCardTightening),
  };
}

/**
 * V40: a structural Omaha made-category estimate for the sampler - no
 * scoring. Exactly two hole cards play: pairs, two pair, trips, boats and
 * quads from rank counts; a flush from suit counts; a straight from a rank
 * bitmask test over every hole-rank pair. Returns the category number
 * scoreOmahaHiPartial would (1..8), ignoring straight flushes (rare, and
 * a category-9 hand passes every threshold this feeds anyway).
 */
const qBoardN = new Int32Array(15);
const qHoleN = new Int32Array(15);
export function omahaQuickCategory(hole: Card[], board: Card[]): number {
  qBoardN.fill(0);
  qHoleN.fill(0);
  let boardMask = 0;
  const suitB = new Int32Array(4);
  const suitH = new Int32Array(4);
  for (const c of board) {
    const r = RANK_VALUES[c.rank];
    qBoardN[r]++;
    boardMask |= 1 << r;
    if (r === 14) boardMask |= 1 << 1;
    suitB[SUIT_INDEX[c.suit]]++;
  }
  for (const c of hole) {
    qHoleN[RANK_VALUES[c.rank]]++;
    suitH[SUIT_INDEX[c.suit]]++;
  }
  let cat = 1;
  // Board structure.
  let boardPair = 0;
  let boardTrips = 0;
  for (let r = 2; r <= 14; r++) {
    if (qBoardN[r] >= 3) boardTrips = r;
    else if (qBoardN[r] === 2) boardPair = r;
  }
  // Hole contact.
  let singleHits = 0; // distinct hole ranks matching a board singleton
  let pairHits = 0; // distinct hole ranks matching a board pair (trips)
  let tripsHit = false; // a hole rank matching board trips (quads)
  let pocketPairs = 0;
  let pocketOnSingle = false; // pocket pair matching a board singleton (set)
  let pocketOnPair = false; // pocket pair matching a board pair (quads)
  for (let r = 2; r <= 14; r++) {
    const h = qHoleN[r];
    if (h === 0) continue;
    const b = qBoardN[r];
    if (h >= 2) {
      pocketPairs++;
      if (b === 1) pocketOnSingle = true;
      if (b >= 2) pocketOnPair = true;
    }
    if (b === 1) singleHits++;
    else if (b === 2) pairHits++;
    else if (b >= 3) tripsHit = true;
  }
  // Exactly two hole cards play, so a pocket pair spends both of them and a
  // board rank hero matches is used once from the hand.
  const pairHit = pairHits >= 1;
  if (tripsHit || pocketOnPair) cat = 8;
  else if (
    pairHits >= 2 ||
    (pairHit && singleHits >= 1) ||
    (pocketOnSingle && boardPair > 0) ||
    (boardTrips > 0 && pocketPairs >= 1)
  )
    cat = 7;
  else if (pairHit || pocketOnSingle || boardTrips > 0) cat = Math.max(cat, 4);
  else if (singleHits >= 2 || (boardPair > 0 && (singleHits >= 1 || pocketPairs >= 1)))
    cat = Math.max(cat, 3);
  else if (singleHits >= 1 || pocketPairs >= 1 || boardPair > 0) cat = Math.max(cat, 2);
  if (cat >= 7) return cat;
  // Flush: three or more board cards of a suit hero holds two of.
  for (let si = 0; si < 4; si++) {
    if (suitB[si] >= 3 && suitH[si] >= 2) return Math.max(cat, 6);
  }
  if (cat >= 6) return cat;
  // Straight: two distinct hole ranks that, with three board ranks, cover
  // five consecutive ranks (ace low counts).
  const holeRanks: number[] = [];
  for (let r = 2; r <= 14; r++) if (qHoleN[r] > 0) holeRanks.push(r);
  if (qHoleN[14] > 0) holeRanks.push(1);
  for (let i = 0; i < holeRanks.length; i++) {
    for (let j = i + 1; j < holeRanks.length; j++) {
      const a = holeRanks[i];
      const b = holeRanks[j];
      if (a === 1 && b === 14) continue;
      const mask = boardMask | (1 << a) | (1 << b);
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      if (hi - lo > 4) continue;
      for (let st = Math.max(1, hi - 4); st <= lo && st <= 10; st++) {
        const window = 31 << st;
        if ((mask & window) === window) return Math.max(cat, 5);
      }
    }
  }
  return cat;
}

/** Cheap structural "strong draw" test for the sampler: a flush draw in a
 *  two-suited board suit, or three hole ranks inside the board's straight
 *  window (a wrap-shaped holding). No scoring. */
export function omahaStrongDrawShape(hole: Card[], board: Card[]): boolean {
  const suitN = new Map<string, number>();
  for (const c of board) suitN.set(c.suit, (suitN.get(c.suit) || 0) + 1);
  for (const [suit, n] of suitN) {
    if (n === 2 && hole.filter((c) => c.suit === suit).length >= 2) return true;
  }
  // A wrap needs a board that can straighten (two ranks within three of
  // each other) and three distinct hole ranks each within two of one of
  // those board ranks, none of them already on the board.
  const boardRanks: number[] = [];
  for (const c of board) boardRanks.push(RANK_VALUES[c.rank]);
  let window = false;
  for (let i = 0; i < boardRanks.length && !window; i++)
    for (let j = i + 1; j < boardRanks.length; j++)
      if (boardRanks[i] !== boardRanks[j] && Math.abs(boardRanks[i] - boardRanks[j]) <= 3) {
        window = true;
        break;
      }
  if (!window) return false;
  let near = 0;
  const seen = new Set<number>();
  for (const c of hole) {
    const r = RANK_VALUES[c.rank];
    if (seen.has(r) || boardRanks.includes(r)) continue;
    seen.add(r);
    for (const b of boardRanks) {
      if (Math.abs(r - b) <= 2) {
        near++;
        break;
      }
    }
  }
  return near >= 3;
}

/**
 * Allocation-free board-contact classifier given 2 integer card IDs and a
 * pre-packed board state + pre-computed madeScore and boardScore.
 * 100% bit-identical to `connectsBoard`.
 */
function connectsBoard2IdsScored(
  id0: number,
  id1: number,
  b: HoldemBoardBits,
  madeScore: number,
  boardScore: number,
  boardCat: number,
  boardLen: number,
  _shortDeck: boolean
): number {
  const cat = Math.floor(madeScore / 0x100000);
  if (isBoardOnlyRiverHand(boardLen, madeScore, boardScore)) return 1;
  const r0 = (id0 >> 2) + 2;
  const r1 = (id1 >> 2) + 2;
  const isPocketPair = r0 === r1;
  if (cat >= 2 && (cat > boardCat || isPocketPair)) return cat;
  const noContact = cat <= boardCat && !isPocketPair ? 1 : cat;
  if (boardLen >= 5) return noContact;

  // Flush draw: 4 to a flush with at least one hole card of the suit.
  const s0 = id0 & 3;
  const s1 = id1 & 3;
  const sameSuit = s0 === s1 ? 1 : 0;
  const cnt0 = (s0 === 0 ? b.sc0 : s0 === 1 ? b.sc1 : s0 === 2 ? b.sc2 : b.sc3) + 1 + sameSuit;
  if (cnt0 >= 4) return 2;
  if (!sameSuit) {
    const cnt1 = (s1 === 0 ? b.sc0 : s1 === 1 ? b.sc1 : s1 === 2 ? b.sc2 : b.sc3) + 1;
    if (cnt1 >= 4) return 2;
  }

  // Open-ended-ish: 4 distinct ranks inside a 5-window [top-4..top] (top in 5..14) using a hole card.
  const holeMask = (1 << r0) | (1 << r1);
  const fullMask = b.once | holeMask;
  if ((OPEN_STRAIGHT_DRAW_WIN_MASK[fullMask] & holeMask) !== 0) return 2;
  return noContact;
}

function connectsBoard2Ids(
  id0: number,
  id1: number,
  b: HoldemBoardBits,
  boardScore: number,
  boardCat: number,
  boardLen: number,
  shortDeck: boolean
): number {
  const madeScore = scoreHoldemPlus2Ids(b, id0, id1, shortDeck);
  return connectsBoard2IdsScored(id0, id1, b, madeScore, boardScore, boardCat, boardLen, shortDeck);
}

const connBoardIdsScratch = new Uint8Array(8);
const connBoardBitsScratch: HoldemBoardBits = {
  once: 0,
  twice: 0,
  thrice: 0,
  four: 0,
  sm0: 0,
  sm1: 0,
  sm2: 0,
  sm3: 0,
  sc0: 0,
  sc1: 0,
  sc2: 0,
  sc3: 0,
  count: 0,
};

/** Does this NLH-family hand connect with the CURRENT board — a pair or
 *  better using it, a flush draw, or an open straight draw? */
export function connectsBoard(hole: Card[], board: Card[], shortDeck: boolean): number {
  // Fast zero-allocation path for standard 2-card NLH/Short Deck hands on 0..5 card boards.
  if (hole.length === 2 && board.length <= 5) {
    const id0 = holdemCardId(hole[0]);
    const id1 = holdemCardId(hole[1]);
    if (id0 >= 0 && id1 >= 0) {
      let ok = true;
      for (let i = 0; i < board.length; i++) {
        const bid = holdemCardId(board[i]);
        if (bid < 0) {
          ok = false;
          break;
        }
        connBoardIdsScratch[i] = bid;
      }
      if (ok) {
        packHoldemBoardBits(connBoardIdsScratch, board.length, connBoardBitsScratch);
        const boardScore =
          board.length > 0 ? scoreHoldemFromBoardBits(connBoardBitsScratch, shortDeck) : 0;
        const boardCat = Math.floor(boardScore / 0x100000);
        return connectsBoard2Ids(
          id0,
          id1,
          connBoardBitsScratch,
          boardScore,
          boardCat,
          board.length,
          shortDeck
        );
      }
    }
  }

  // Generic fallback (3-card Pineapple or malformed test cards).
  const all = hole.concat(board);
  const madeScore = scoreHoldem(all, all.length, shortDeck);
  const cat = Math.floor(madeScore / 0x100000);
  const boardScore = board.length > 0 ? scoreHoldem(board, board.length, shortDeck) : 0;
  const boardCat = Math.floor(boardScore / 0x100000);
  if (isBoardOnlyRiverHand(board.length, madeScore, boardScore)) return 1;
  const isPocketPair = hole.length === 2 && hole[0].rank === hole[1].rank;
  if (cat >= 2 && (cat > boardCat || isPocketPair)) {
    return cat;
  }
  const noContact = cat <= boardCat && !isPocketPair ? 1 : cat;
  if (board.length >= 5) return noContact; // river: no draws left
  // Flush draw: 4 to a flush with at least one hole card of the suit.
  let sc0 = 0;
  let sc1 = 0;
  let sc2 = 0;
  let sc3 = 0;
  let mask = 0;
  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    const s = SUIT_INDEX[c.suit];
    if (s === 0) sc0++;
    else if (s === 1) sc1++;
    else if (s === 2) sc2++;
    else if (s === 3) sc3++;
    mask |= 1 << RANK_VALUES[c.rank];
  }
  for (let i = 0; i < hole.length; i++) {
    const s = SUIT_INDEX[hole[i].suit];
    const n = s === 0 ? sc0 : s === 1 ? sc1 : s === 2 ? sc2 : s === 3 ? sc3 : 0;
    if (n >= 4) return 2;
  }
  // Open-ended-ish: 4 distinct ranks inside a 5-window using a hole card.
  let holeMask = 0;
  for (let i = 0; i < hole.length; i++) holeMask |= 1 << RANK_VALUES[hole[i].rank];
  if ((mask & ~0x7fff) === 0 && (OPEN_STRAIGHT_DRAW_WIN_MASK[mask] & holeMask) !== 0) return 2;
  return noContact;
}

/**
 * Estimate hero's equity (0..1) vs `numOpponents` random hands. Handles all
 * supported variants. Draws are priced naturally because the runout completes
 * the board every iteration.
 */

// ═══════════════════════════════════════════════════════════════════════════════
// V13 EXACT BAND SAMPLING (2026-08-23)
// ═══════════════════════════════════════════════════════════════════════════════
// The band sampler used REJECTION sampling: redraw uniformly up to `tries`
// times and, if nothing landed in the band, keep the CLOSEST MISS at full
// weight. For a tight read that is a disaster, because the tighter the band the
// lower the per-draw hit rate and so the more often the fallback fires — and
// the fallback's expected value is the best of ~15 draws that all FAILED the
// band, i.e. a hand just under it.
//
// Measured, hero AQs on A-K-7 against a [0.85, 1.0] read (27 legal combos, 2.5%
// of the deck): true equity 55.4%, sampler 72.4% — SEVENTEEN POINTS too high,
// systematically, in hero's favour. A horse facing a 4-bet priced its hand as a
// crush and called off.
//
// A two-card range is small enough to enumerate exactly, so there is no reason
// to sample it by rejection at all. The tables below hold every combo sorted by
// preflop percentile; a band is then a CONTIGUOUS SLICE found by binary search,
// and sampling is one uniform draw from that slice plus a collision check
// against the cards already dealt. Exact, and cheaper than the loop it replaces.
// Omaha keeps the old path — its combo space is far too large to enumerate.

type ComboTable = {
  scores: Float64Array;
  c1: Card[];
  c2: Card[];
  id1: Uint8Array;
  id2: Uint8Array;
};

function buildComboTable(shortDeck: boolean): ComboTable {
  const src = shortDeck ? SHORT_DECK_CARDS : FULL_DECK;
  const rows: Array<{ s: number; a: Card; b: Card }> = [];
  for (let i = 0; i < src.length; i++) {
    for (let j = i + 1; j < src.length; j++) {
      rows.push({ s: holdemPreflopScore(src[i], src[j], shortDeck), a: src[i], b: src[j] });
    }
  }
  rows.sort((x, y) => x.s - y.s);
  const scores = new Float64Array(rows.length);
  const c1: Card[] = new Array(rows.length);
  const c2: Card[] = new Array(rows.length);
  const id1 = new Uint8Array(rows.length);
  const id2 = new Uint8Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    scores[i] = rows[i].s;
    c1[i] = rows[i].a;
    c2[i] = rows[i].b;
    id1[i] = cardId(rows[i].a);
    id2[i] = cardId(rows[i].b);
  }
  return { scores, c1, c2, id1, id2 };
}

let comboFull: ComboTable | null = null;
let comboShort: ComboTable | null = null;
const comboTable = (shortDeck: boolean): ComboTable => {
  if (shortDeck) return (comboShort ??= buildComboTable(true));
  return (comboFull ??= buildComboTable(false));
};

// Lazy 52x52 preflop-score lookup tables (21 KB each) for zero-overhead NLH ID scoring.
let holdemPreflopTableNormal: Float64Array | null = null;
let holdemPreflopTableShort: Float64Array | null = null;
function getHoldemPreflopTable(shortDeck: boolean): Float64Array {
  if (shortDeck) {
    if (!holdemPreflopTableShort) {
      const t = new Float64Array(52 * 52);
      for (let a = 0; a < 52; a++) {
        const ca = CARD_BY_ID[a];
        for (let b = 0; b < 52; b++) {
          t[a * 52 + b] = holdemPreflopScore(ca, CARD_BY_ID[b], true);
        }
      }
      holdemPreflopTableShort = t;
    }
    return holdemPreflopTableShort;
  }
  if (!holdemPreflopTableNormal) {
    const t = new Float64Array(52 * 52);
    for (let a = 0; a < 52; a++) {
      const ca = CARD_BY_ID[a];
      for (let b = 0; b < 52; b++) {
        t[a * 52 + b] = holdemPreflopScore(ca, CARD_BY_ID[b], false);
      }
    }
    holdemPreflopTableNormal = t;
  }
  return holdemPreflopTableNormal;
}

/** First index whose score is >= v. */
function lowerBound(a: Float64Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Availability scratch, indexed by card id — reused, never allocated. */
const cardAvail = new Uint8Array(64);
const cardId = (c: Card): number => ((RANK_VALUES[c.rank] - 2) << 2) | (SUIT_INDEX[c.suit] ?? 0);
const CARD_BY_ID: Card[] = new Array(52);
for (const c of FULL_DECK) CARD_BY_ID[cardId(c)] = c;

/**
 * Place an in-band two-card hand into deck[windowStart..windowStart+1] by
 * swapping it in from the undealt remainder. Returns false when the band has no
 * combo left that avoids the cards already dealt, in which case the caller
 * keeps its uniform draw.
 */
function placeBandCombo(
  deck: Card[],
  windowStart: number,
  n: number,
  band: [number, number],
  shortDeck: boolean
): boolean {
  const tbl = comboTable(shortDeck);
  const lo = lowerBound(tbl.scores, band[0]);
  const hi = lowerBound(tbl.scores, band[1] + 1e-12);
  const span = hi - lo;
  if (span <= 0) return false;

  const id1 = tbl.id1;
  const id2 = tbl.id2;
  cardAvail.fill(0);
  for (let i = windowStart; i < n; i++) cardAvail[cardId(deck[i])] = 1;

  for (let attempt = 0; attempt < 24; attempt++) {
    const idx = lo + Math.floor(fastRandom() * span);
    if (!cardAvail[id1[idx]] || !cardAvail[id2[idx]]) continue;
    const a = tbl.c1[idx];
    const b = tbl.c2[idx];
    // Swap both into the window.
    for (let k = 0; k < 2; k++) {
      const want = k === 0 ? a : b;
      const slot = windowStart + k;
      if (deck[slot] === want) continue;
      for (let j = slot; j < n; j++) {
        if (deck[j] === want) {
          const tmp = deck[slot];
          deck[slot] = deck[j];
          deck[j] = tmp;
          break;
        }
      }
    }
    return true;
  }
  return false;
}

/** O(1) deckIds/deckPos band placement. Bit-identical deck permutation & RNG order to placeBandCombo. */
function placeBandComboFast(
  deckIds: Uint8Array,
  deckPos: Int8Array,
  windowStart: number,
  tbl: ComboTable,
  lo: number,
  hi: number
): boolean {
  const span = hi - lo;
  if (span <= 0) return false;
  const id1 = tbl.id1;
  const id2 = tbl.id2;
  for (let attempt = 0; attempt < 24; attempt++) {
    const idx = lo + Math.floor(fastRandom() * span);
    const a = id1[idx];
    const b = id2[idx];
    if (deckPos[a] < windowStart || deckPos[b] < windowStart) continue;
    const posA = deckPos[a];
    if (posA !== windowStart) {
      const prev0 = deckIds[windowStart];
      deckIds[windowStart] = a;
      deckIds[posA] = prev0;
      deckPos[a] = windowStart;
      deckPos[prev0] = posA;
    }
    const slot1 = windowStart + 1;
    const posB = deckPos[b];
    if (posB !== slot1) {
      const prev1 = deckIds[slot1];
      deckIds[slot1] = b;
      deckIds[posB] = prev1;
      deckPos[b] = slot1;
      deckPos[prev1] = posB;
    }
    return true;
  }
  return false;
}

// ═══════════════════════════════════════════════════════════════════════════════
// V16 OMAHA RESERVOIR BAND SAMPLING (2026-08-26)
// ═══════════════════════════════════════════════════════════════════════════════
// The V13 exact-combo fix reached only NLH: an Omaha combo space cannot be
// enumerated, so Omaha bands kept REJECTION sampling — and its fallback keeps
// the CLOSEST MISS at full weight. For a tight band nearly every uniform draw
// scores far BELOW it, so the fallback hand is systematically weaker than the
// read and hero's equity is overstated in exactly the pots where reads matter
// most (PLO 3-bet and 4-bet pots) — the same bias family measured at +17
// equity points in NLH before V13.
//
// The space cannot be enumerated, but it does not need to be: a large SORTED
// EMPIRICAL RESERVOIR of random combos approximates the score distribution to
// sampling error. A band is then a contiguous slice found by binary search,
// exactly like the NLH combo table, and the closest-miss fallback becomes the
// rare case (dealt-card collisions only) instead of the common one. Built
// lazily per (holeCount, hiLo) with a PRIVATE deterministic RNG so building
// never disturbs the live fastRandom stream mid-decision.

type OmahaReservoir = {
  scores: Float64Array;
  /** Packed flat `[i * holeCount + k] -> cardId(0..51)` array (zero boxed Card[][] arrays). */
  cardIds: Uint8Array;
  holeCount: number;
};
const omahaReservoirs = new Map<string, OmahaReservoir>();
const OMAHA_RESERVOIR_SIZE = 16384;

/**
 * UPGRADE 04 USE, PER DECISION (2026-11-21, evidence only). buildOmahaReservoir's
 * counter fires once per process and shape, so it counts worker starts, not the
 * decisions that rank Omaha hands against the reservoir. Every read of a reservoir
 * (omahaPreflopPercentile, placeOmahaBandCombo, placeOmahaPressureCombo) adds one
 * here: a plain integer, monotonic and never reset, read by nothing in a decision.
 * The decision's owner (workerRuntime executeFastWithUpgradeEvidence) takes it
 * before and after one FAST decision and, when it moved, fires
 * upgrade04_reservoir_used_seen once for that decision. No counter call sits in the
 * equity loops: a read costs one increment.
 */
let omahaReservoirReads = 0;
export function omahaReservoirReadsTotal(): number {
  return omahaReservoirReads;
}

function buildOmahaReservoir(holeCount: number, isHiLo: boolean): OmahaReservoir {
  // Evidence, once per process and reservoir: which reservoirs this process
  // built and therefore ranks Omaha hands against.
  noteFire(`upgrade04_omaha_reservoir_${holeCount}${isHiLo ? '_hilo' : ''}_seen`);
  let s = (0x9e3779b9 ^ (holeCount * 2654435761) ^ (isHiLo ? 0x85ebca6b : 0)) >>> 0 || 1;
  const rnd = (): number => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x100000000;
  };
  const deck = FULL_DECK.slice();
  const entries: Array<{ score: number; ids: number[] }> = [];
  for (let i = 0; i < OMAHA_RESERVOIR_SIZE; i++) {
    for (let j = 0; j < holeCount; j++) {
      const k = j + Math.floor(rnd() * (deck.length - j));
      const t = deck[j];
      deck[j] = deck[k];
      deck[k] = t;
    }
    const cards = deck.slice(0, holeCount);
    const ids = new Array<number>(holeCount);
    for (let k = 0; k < holeCount; k++) ids[k] = cardId(cards[k]);
    entries.push({ score: omahaPreflopScore(cards, isHiLo), ids });
  }
  entries.sort((x, y) => x.score - y.score);
  const scores = new Float64Array(entries.length);
  const cardIds = new Uint8Array(entries.length * holeCount);
  for (let i = 0; i < entries.length; i++) {
    scores[i] = entries[i].score;
    const ids = entries[i].ids;
    const base = i * holeCount;
    for (let k = 0; k < holeCount; k++) {
      cardIds[base + k] = ids[k];
    }
  }
  return { scores, cardIds, holeCount };
}

/**
 * Exported for the ground-truth test.
 *
 * BAND SEMANTICS — the discovery that made this fix bigger than a sampler
 * swap: HorseMind's bands are PERCENTILE-INTENT ("this line means a top-15%
 * hand"), and the NLH combo table delivers that because holdemPreflopScore
 * is percentile-style. omahaPreflopScore is NOT — its distribution is
 * compressed (median 0.24, p99 0.59), so matching band VALUES against Omaha
 * SCORES selects almost nothing: a [0.85, 1.0] "3-bettor" read is beyond
 * p99.9, the rejection sampler never once found an in-band hand, and every
 * "read" degraded to closest-miss noise. The reservoir therefore maps bands
 * through its own empirical CDF: band [0.85, 1.0] = the top 15% of sorted
 * combos BY INDEX. That is what the read meant all along.
 */

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * OMAHA PREFLOP PERCENTILE — the same CDF correction, for the DECISION
 * thresholds (Dan 2026-08-30, after a live PLO spin)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The comment above records that omahaPreflopScore is NOT percentile-style
 * and that matching percentile-intent BANDS against it selects almost
 * nothing. The reservoir fixed that for HorseMind's reads. It was never
 * applied to the place it matters most: the preflop decision itself.
 *
 * decidePreflopV7's thresholds are percentile-intent — they are calibrated
 * against holdemPreflopScore, which IS percentile-style. HorseLogic fed them
 * the raw Omaha score, whose distribution is compressed:
 *
 *     median 0.24, p75 0.32, max observed 0.72   (measured over 300 deals)
 *
 * So in PLO every hand read as bottom-quartile trash. Measured against the
 * live decide() before this fix, 3-max PLO spin, SB unopened:
 *
 *     first to act   ->  call 212, fold 88, RAISE 0 of 300
 *
 * Zero opens, ever. That is exactly what Dan saw: horses that never raise,
 * never re-raise, and fold to a pot-sized bet.
 *
 * THE FIX: map the score through its own empirical CDF, so the median PLO
 * hand becomes 0.5 and the existing thresholds mean what they say. Ties take
 * the MID-rank so a common score does not slam to the bottom of its block.
 * Same reservoir, same private RNG, cached per (holeCount, isHiLo) — one
 * binary search per decision, no I/O, and the postflop path is untouched
 * because it already uses real Monte Carlo equity.
 */
/**
 * The EXACT hold'em score distribution: all 1,326 two-card combos, scored
 * and sorted once. Used to quantile-match Omaha onto the scale the preflop
 * thresholds were actually tuned against.
 *
 * WHY QUANTILE-MATCHING AND NOT A PLAIN PERCENTILE — measured, because the
 * obvious answer is wrong. Hold'em's own score is NOT uniform either:
 *
 *     holdem    median 0.236   p75 0.410   p99 1.000   max 1.000
 *     omaha     median 0.240   p75 0.317   p99 0.640   max 0.850
 *
 * The medians nearly agree; the TOP END does not. Hold'em's best hands
 * saturate at 1.0, so a 3-bet bar at t(0.74) is cleared by a real slice of
 * its range. Omaha never gets there at all — p99 is 0.64 — so the same bar
 * selects essentially nothing, which is why the fleet 3-bet 0.3% of the
 * time. Mapping Omaha to a FLAT percentile would fix the sticking but
 * overshoot the other way: every threshold would suddenly admit far more of
 * the range than the same threshold admits in hold'em. Matching quantiles
 * makes a 90th-percentile PLO hand score exactly what a 90th-percentile
 * hold'em hand scores, so every bar in decidePreflopV7 means the same thing
 * in both games — which is what "percentile-intent" claimed all along.
 */
let holdemScoreCdf: Float64Array | null = null;
function holdemCdf(): Float64Array {
  if (holdemScoreCdf) return holdemScoreCdf;
  const d = FULL_DECK;
  const out: number[] = [];
  for (let i = 0; i < d.length; i++) {
    for (let j = i + 1; j < d.length; j++) {
      out.push(holdemPreflopScore(d[i], d[j], false));
    }
  }
  out.sort((a, b) => a - b);
  holdemScoreCdf = new Float64Array(out);
  return holdemScoreCdf;
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * THE SAME CORRECTION FOR SHORT DECK AND PINEAPPLE (Dan 2026-08-30)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The PLO fix exposed the same defect running the OTHER way. Sweeping every
 * live variant's preflop strength against the identical spot showed:
 *
 *     variant      median  p75    | opens | facing a pot raise
 *     nlh          0.232   0.410  |  22%  | fold 48%
 *     short_deck   0.420   0.620  |  40%  | fold 23%
 *     pineapple    0.493   0.713  |  51%  | fold 15%
 *
 * Short deck deals from 36 cards and pineapple deals three, so in both games
 * every hand is genuinely better in ABSOLUTE terms — and both score
 * functions faithfully say so. But decidePreflopV7's bars are
 * PERCENTILE-INTENT: "open the top ~20%" is a statement about rank, not
 * about an absolute number. Feeding an inflated score against a fixed bar
 * does not express "this game plays looser", it just silently doubles the
 * opening range and folds a pot-sized raise 15% of the time.
 *
 * Variant intent belongs where it is already expressed and visible: the V8
 * style overlay in HorseLogic (Omaha tightens 1.03 and trims slowplay,
 * short deck trims bluffs). The SCALE should be neutral so those knobs mean
 * what they say. So every variant is mapped onto the hold'em scale by
 * quantile, and any deliberate widening is a separate, reviewable decision
 * rather than an artifact of a scoring range.
 *
 * Both CDFs are EXACT, not sampled — 630 two-card combos from the 36-card
 * deck, 22,100 three-card combos from 52 — built once and cached.
 */
let shortDeckCdf: Float64Array | null = null;
function shortDeckScoreCdf(): Float64Array {
  if (shortDeckCdf) return shortDeckCdf;
  const d = SHORT_DECK_CARDS;
  const out: number[] = [];
  for (let i = 0; i < d.length; i++) {
    for (let j = i + 1; j < d.length; j++) out.push(holdemPreflopScore(d[i], d[j], true));
  }
  out.sort((a, b) => a - b);
  shortDeckCdf = new Float64Array(out);
  return shortDeckCdf;
}

let pineappleCdf: Float64Array | null = null;
function pineappleScoreCdf(shortDeck: boolean): Float64Array {
  if (!shortDeck && pineappleCdf) return pineappleCdf;
  const d = shortDeck ? SHORT_DECK_CARDS : FULL_DECK;
  const out: number[] = [];
  for (let i = 0; i < d.length; i++) {
    for (let j = i + 1; j < d.length; j++) {
      for (let k = j + 1; k < d.length; k++) {
        out.push(pineapplePreflopScore([d[i], d[j], d[k]], shortDeck));
      }
    }
  }
  out.sort((a, b) => a - b);
  const arr = new Float64Array(out);
  if (!shortDeck) pineappleCdf = arr;
  return arr;
}

/** Rank a value inside a sorted array and return the mid-rank percentile. */
function midRankPercentile(sorted: Float64Array, v: number): number {
  const n = sorted.length;
  if (n === 0) return v;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  const lower = lo;
  let lo2 = lower;
  let hi2 = n;
  while (lo2 < hi2) {
    const mid = (lo2 + hi2) >> 1;
    if (sorted[mid] <= v) lo2 = mid + 1;
    else hi2 = mid;
  }
  return clamp01((lower + lo2) / 2 / n);
}

/** The hold'em score sitting at a given quantile. */
function holdemAtQuantile(p: number): number {
  const cdf = holdemCdf();
  const idx = Math.min(cdf.length - 1, Math.max(0, Math.round(p * (cdf.length - 1))));
  return cdf[idx];
}

/**
 * Short-deck preflop strength ON THE HOLD'EM SCALE. Without this a 6+ horse
 * opened 40% of hands and folded a pot-sized raise 23% of the time, purely
 * because a 36-card deck inflates every score.
 */
export function shortDeckPreflopStrength(c1: Card, c2: Card): number {
  return holdemAtQuantile(midRankPercentile(shortDeckScoreCdf(), holdemPreflopScore(c1, c2, true)));
}

/**
 * Pineapple preflop strength ON THE HOLD'EM SCALE. Without this a pineapple
 * horse opened 51% and folded a pot-sized raise 15% of the time.
 */
export function pineapplePreflopStrength(cards: Card[], shortDeck: boolean): number {
  const raw = pineapplePreflopScore(cards, shortDeck);
  return holdemAtQuantile(midRankPercentile(pineappleScoreCdf(shortDeck), raw));
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * MULTIWAY VALUE BARS — the same scale bug, on the opponent-count axis
 * (Dan 2026-08-30)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * decidePostflop's VALUE-BET bars are written as absolute equity numbers
 * (`equity >= 0.8 + mw`, `0.62 + mw`, `0.52 + mw`). They were calibrated
 * against the HEADS-UP equity distribution. But `equity` is computed against
 * min(oppCount, 4) opponents, and that distribution collapses as opponents
 * are added. Measured, 250 random NLH flops per column:
 *
 *     opps  median   %>=0.80   mw     effective bar   % clearing it
 *      1     0.473      9%     0.00       0.80             9%
 *      2     0.280      2%     0.03       0.83             2%
 *      4     0.154      0%     0.09       0.89             0%
 *
 * So the bar meant "top ~9% of hands" heads-up and "literally nothing" four
 * ways — and `mw` pushed it UP on a distribution that had already collapsed
 * DOWN, compounding instead of conserving. Live consequence, measured
 * through decide() before this fix: a preflop raiser c-bet 71% heads-up,
 * 24% three-handed and 2% five-handed, in EVERY variant. A fleet that never
 * bets multiway is both exploitable and visibly robotic.
 *
 * THE FIX, mirroring the preflop variant fix: express the bar as the
 * PERCENTILE it was always meant to be, and look up the equity that sits at
 * that percentile for the actual opponent count. `mw` then supplies the
 * intended extra multiway tightening on top of a scale-neutral bar, which is
 * what it was for.
 *
 * ONLY the value-BET bars use this. The calling side compares equity to POT
 * ODDS — a true probability against a true probability — and must keep raw
 * equity. Normalising that would misprice every call.
 *
 * Deciles measured over 600 random flops per cell (nlh and plo4 averaged;
 * they agree within a few points, so one table serves every variant — the
 * dilution is a property of counting opponents, not of the game).
 */
const EQ_DECILES: Record<number, number[]> = {
  1: [0.112, 0.258, 0.323, 0.378, 0.428, 0.483, 0.543, 0.596, 0.668, 0.776, 0.974],
  2: [0.038, 0.124, 0.163, 0.2, 0.244, 0.291, 0.344, 0.398, 0.479, 0.607, 0.929],
  3: [0.009, 0.075, 0.101, 0.129, 0.165, 0.202, 0.241, 0.291, 0.37, 0.502, 0.907],
  4: [0.002, 0.05, 0.073, 0.092, 0.12, 0.152, 0.187, 0.228, 0.296, 0.422, 0.897],
};

/** Quantile of `v` within a sorted decile table, linearly interpolated. */
function quantileOf(table: number[], v: number): number {
  if (v <= table[0]) return 0;
  if (v >= table[table.length - 1]) return 1;
  for (let i = 1; i < table.length; i++) {
    if (v <= table[i]) {
      const span = table[i] - table[i - 1];
      const frac = span > 0 ? (v - table[i - 1]) / span : 0;
      return (i - 1 + frac) / (table.length - 1);
    }
  }
  return 1;
}

/** The value at quantile `q` in a decile table, linearly interpolated. */
function valueAtQuantile(table: number[], q: number): number {
  const x = clamp01(q) * (table.length - 1);
  const lo = Math.floor(x);
  const hi = Math.min(table.length - 1, lo + 1);
  return table[lo] + (table[hi] - table[lo]) * (x - lo);
}

/**
 * Translate a value-bet bar written on the HEADS-UP equity scale into the
 * equivalent bar for `oppCount` opponents, preserving the PERCENTILE of hand
 * strength the bar was calibrated to mean.
 *
 * Heads-up it returns the bar unchanged, so nothing about HU play moves.
 */
export function multiwayValueBar(headsUpBar: number, oppCount: number): number {
  const n = Math.max(1, Math.min(4, Math.floor(oppCount)));
  if (n === 1) return headsUpBar;
  const q = quantileOf(EQ_DECILES[1], headsUpBar);
  return valueAtQuantile(EQ_DECILES[n], q);
}

/**
 * Omaha preflop strength ON THE HOLD'EM SCALE — what decidePreflopV7's
 * thresholds have always assumed they were being handed. Percentile first
 * (through the Omaha reservoir), then the hold'em score at that same
 * quantile. See omahaPreflopPercentile and holdemCdf for the measurements.
 */
export function omahaPreflopStrength(cards: Card[], isHiLo: boolean): number {
  if (cards.length < 4) return omahaPreflopScore(cards, isHiLo);
  const p = omahaPreflopPercentile(cards, isHiLo);
  const cdf = holdemCdf();
  const idx = Math.min(cdf.length - 1, Math.max(0, Math.round(p * (cdf.length - 1))));
  return cdf[idx];
}

/**
 * V86 Elite Omaha Preflop Strength (PLO4 / PLO5 / PLO6 / PLO8).
 * Preserves `omahaPreflopStrength` / `omahaReservoirs` bit-for-bit for range
 * construction while breaking 5/6-card score-cap saturation, rewarding clean
 * double-suited 4-card rundowns (`JT98ds`, `KQJTds`, `AQJTds`) and nut+king
 * suit combinations, and penalizing 3+-of-a-suit self-blockers and 5/6-card
 * disconnected danglers.
 */
function isPlayableFourCardTripsSubcore(sub: Card[]): boolean {
  const rc = new Map<number, number>();
  const sc = new Map<string, number>();
  for (const c of sub) {
    const r = RANK_VALUES[c.rank];
    rc.set(r, (rc.get(r) || 0) + 1);
    sc.set(c.suit, (sc.get(c.suit) || 0) + 1);
  }
  let maxCnt = 0;
  for (const cnt of rc.values()) {
    if (cnt > maxCnt) maxCnt = cnt;
  }
  if (maxCnt >= 3) return false;

  let suitPairs = 0;
  for (const cnt of sc.values()) {
    if (cnt >= 2) suitPairs++;
  }
  if (suitPairs < 2) return false;

  const aces = rc.get(14) || 0;
  if (aces === 2) {
    const side = sub.filter((x) => x.rank !== 'A').map((x) => RANK_VALUES[x.rank]);
    return (
      side.length === 2 && (side.every((r) => r >= 10) || (side[0] === side[1] && side[0] >= 8))
    );
  }

  const highCards = [...rc.keys()].filter((r) => r >= 10).length;
  if (highCards >= 4) return true;

  if (maxCnt === 1 && rc.size === 4) {
    const ranks = [...rc.keys()].sort((a, b) => a - b);
    const span = ranks[3] - ranks[0];
    if (span <= 4 && ranks[3] >= 9 && ranks[0] >= 6) return true;
  }

  return (rc.get(13) || 0) === 2 || (rc.get(12) || 0) === 2;
}

export function omahaElitePreflopStrength(cards: Card[], isHiLo: boolean): number {
  const base = omahaPreflopStrength(cards, isHiLo);
  if (cards.length < 4) return base;

  const sc = new Map<string, number>();
  const rc = new Map<number, number>();
  for (const c of cards) {
    sc.set(c.suit, (sc.get(c.suit) || 0) + 1);
    const r = RANK_VALUES[c.rank];
    rc.set(r, (rc.get(r) || 0) + 1);
  }

  // Trips/quads in hand remain near-unplayable unless 5/6-card Omaha holds a
  // genuine double-suited playable 4-card sub-core alongside a single extra trip blocker.
  let maxRankCount = 0;
  for (const cnt of rc.values()) {
    if (cnt > maxRankCount) maxRankCount = cnt;
  }
  if (maxRankCount >= 3) {
    if (cards.length >= 5 && maxRankCount === 3) {
      let bestSubScore = -1;
      const n = cards.length;
      for (let a = 0; a < n - 3; a++) {
        for (let b = a + 1; b < n - 2; b++) {
          for (let c = b + 1; c < n - 1; c++) {
            for (let d = c + 1; d < n; d++) {
              const sub = [cards[a], cards[b], cards[c], cards[d]];
              if (!isPlayableFourCardTripsSubcore(sub)) continue;
              const s = omahaElitePreflopStrength(sub, isHiLo);
              if (s > bestSubScore) bestSubScore = s;
            }
          }
        }
      }
      if (bestSubScore >= 0) {
        return clamp01(Math.max(0.55, bestSubScore - 0.06));
      }
    }
    return Math.min(base, 0.18);
  }

  let cleanTwoCardSuits = 0;
  let threeOfSuitCount = 0;
  let fourPlusSuitCount = 0;
  let nutAceCleanSuit = false;
  let kingSecondarySuit = false;

  for (const [suit, cnt] of sc) {
    if (cnt === 2) cleanTwoCardSuits++;
    else if (cnt === 3) threeOfSuitCount++;
    else if (cnt >= 4) fourPlusSuitCount++;

    if (cnt >= 2 && cnt <= 3) {
      const hasA = cards.some((c) => c.suit === suit && c.rank === 'A');
      const hasK = cards.some((c) => c.suit === suit && c.rank === 'K');
      if (hasA && cnt === 2) nutAceCleanSuit = true;
      else if (hasK && !hasA && cnt === 2) kingSecondarySuit = true;
    }
  }

  // Tightest 4-card distinct-rank window (Ace also plays low for wheel rundowns)
  const uniq = [...rc.keys()].sort((a, b) => a - b);
  const wheelAware = uniq.includes(14) ? [1, ...uniq] : uniq;
  let bestSpan = 99;
  let bestWindowTop = 0;
  for (let i = 0; i + 3 < wheelAware.length; i++) {
    const span = wheelAware[i + 3] - wheelAware[i];
    if (span < bestSpan || (span === bestSpan && wheelAware[i + 3] > bestWindowTop)) {
      bestSpan = span;
      bestWindowTop = wheelAware[i + 3];
    }
  }

  let delta = 0;

  // Reward clean rundowns & connected broadways that Hutchison/percentile ladders underrate
  if (!isHiLo && bestSpan === 3 && bestWindowTop >= 8) {
    delta += cleanTwoCardSuits >= 2 ? 0.085 : cleanTwoCardSuits === 1 ? 0.055 : 0.03;
  } else if (!isHiLo && bestSpan === 4 && bestWindowTop >= 9) {
    delta += cleanTwoCardSuits >= 2 ? 0.06 : cleanTwoCardSuits === 1 ? 0.035 : 0.015;
  }

  // Nut-flush + secondary King-flush exclusivity bonus
  if (nutAceCleanSuit) delta += 0.028;
  if (kingSecondarySuit && cleanTwoCardSuits >= 2) delta += 0.018;

  // Self-blocked suit penalties (3+ cards of same suit eat hero's own flush outs)
  if (threeOfSuitCount > 0) delta -= threeOfSuitCount * (cards.length >= 6 ? 0.028 : 0.035);
  if (fourPlusSuitCount > 0) delta -= fourPlusSuitCount * 0.085;

  // PLO5 / PLO6 saturation de-clustering: punish loose multi-card hands that lack
  // both a tight 4-card core and clean nut/double-suited coordination
  if (cards.length >= 5) {
    const hasAA = (rc.get(14) || 0) === 2;
    if (!hasAA && bestSpan >= 6 && !nutAceCleanSuit && cleanTwoCardSuits < 2) {
      delta -= cards.length >= 6 ? 0.065 : 0.045;
    }
  }

  // PLO8 two-way scoop boost (A2 + nut suit / wheel backup + high connectivity)
  if (isHiLo) {
    const hasA = rc.has(14);
    const has2 = rc.has(2);
    const has3 = rc.has(3);
    if (hasA && has2 && (nutAceCleanSuit || cleanTwoCardSuits >= 2 || has3)) {
      delta += 0.055;
    } else if (!hasA && !has2 && bestSpan >= 5) {
      // Middle one-way hands in PLO8 get quartered or scooped
      delta -= 0.05;
    }
  }

  return clamp01(base + delta);
}

/**
 * V86 Short Deck (6+) Preflop Shape Strength.
 * Boosts suited Aces and suited connectors/one-gappers (where straights & flushes
 * dominate in 36-card decks and flushes beat full houses) while re-centering small
 * pocket pairs (66-99), dominated offsuit Aces, and disconnected offsuit/rag hands
 * onto the Hold'em preflop threshold scale (rank 6 is the bottom rank of the 36-card deck).
 */
export function shortDeckElitePreflopStrength(cards: readonly Card[]): number {
  if (cards.length !== 2) return holdemPreflopScore(cards[0], cards[1], true);
  const base = holdemPreflopScore(cards[0], cards[1], true);
  const r1 = RANK_VALUES[cards[0].rank];
  const r2 = RANK_VALUES[cards[1].rank];
  const hi = Math.max(r1, r2);
  const lo = Math.min(r1, r2);
  const suited = cards[0].suit === cards[1].suit;
  // In 6+, Ace plays as 5 next to 6 (A-6-7-8-9 straight)
  const gap = hi === 14 && lo <= 9 ? Math.min(hi - lo, lo - 5) : hi - lo;

  let delta = 0;
  if (r1 === r2) {
    if (hi <= 7)
      delta -= 0.14; // 66-77: bottom pairs of 36-card deck; sets lose to flushes
    else if (hi === 8) delta -= 0.11;
    else if (hi === 9) delta -= 0.075;
    else if (hi === 10) delta -= 0.03;
  } else if (suited) {
    if (hi === 14)
      delta += 0.065; // Nut flush draw is king in 6+
    else if (gap <= 1 && lo >= 7)
      delta += 0.07; // KQs, QJs, JTs, T9s, 98s, 87s
    else if (gap === 1 && lo === 6)
      delta += 0.04; // 76s
    else if (gap === 2 && lo >= 8)
      delta += 0.045; // KJs, QTs, J9s, T8s
    else if (gap >= 3 && lo <= 8) delta -= 0.1; // Disconnected low suited gappers
  } else {
    if (hi === 14 && lo <= 9)
      delta -= 0.14; // A6o-A9o lack nut flush equity & face reverse implied odds
    else if (lo >= 10) {
      if (hi === 14 && lo === 13) delta += 0;
      else if (gap === 1) delta -= 0.02;
      else delta -= 0.06;
    } else if (gap === 1 && lo >= 7) {
      delta -= 0.09; // T9o, 98o, 87o
    } else {
      delta -= 0.15; // Disconnected offsuit rags (K6o-K9o, Q6o-Q9o, J6o-J9o, T6o-T8o, 76o, etc.)
    }
  }
  return clamp01(base + delta);
}

export function omahaPreflopPercentile(cards: Card[], isHiLo: boolean): number {
  const raw = omahaPreflopScore(cards, isHiLo);
  const holeCount = cards.length;
  // Below four cards there is no Omaha hand to rank; the raw score is all
  // there is, and callers already guard this.
  if (holeCount < 4) return raw;

  const key = `${holeCount}${isHiLo ? 'h' : ''}`;
  let rv = omahaReservoirs.get(key);
  if (!rv) {
    rv = buildOmahaReservoir(holeCount, isHiLo);
    omahaReservoirs.set(key, rv);
  }
  omahaReservoirReads++;
  const s = rv.scores;
  const n = s.length;
  if (n === 0) return raw;

  // lower bound: how many reservoir scores are strictly below this hand
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid] < raw) lo = mid + 1;
    else hi = mid;
  }
  const lower = lo;
  // upper bound: end of the tie block
  let lo2 = lower;
  let hi2 = n;
  while (lo2 < hi2) {
    const mid = (lo2 + hi2) >> 1;
    if (s[mid] <= raw) lo2 = mid + 1;
    else hi2 = mid;
  }
  return clamp01((lower + lo2) / 2 / n);
}

/**
 * omahaBombPotFacingBetIsPriced: draws from the same distribution placeOmahaBandCombo places into a window (uniform
 * over the reservoir hands of the band whose cards are all in deck[0..n)), many times over one fixed deck, without
 * moving the deck: the availability is read once. Returns null when the band is empty or illegal.
 */
function omahaBandDrawer(
  deck: readonly Card[],
  n: number,
  band: [number, number],
  holeCount: number,
  isHiLo: boolean
): ((out: Card[]) => boolean) | null {
  if (band[0] > 1 || band[1] < 0 || band[1] <= band[0]) return null;
  const key = `${holeCount}${isHiLo ? 'h' : ''}`;
  let rv = omahaReservoirs.get(key);
  if (!rv) {
    rv = buildOmahaReservoir(holeCount, isHiLo);
    omahaReservoirs.set(key, rv);
  }
  const res = rv;
  const size = res.scores.length;
  const lo = Math.max(0, Math.min(size - 1, Math.floor(clamp01(band[0]) * size)));
  const hi = Math.max(lo + 1, Math.min(size, Math.ceil(clamp01(band[1]) * size)));
  const span = hi - lo;
  const byId: Array<Card | undefined> = new Array(64);
  for (let i = 0; i < n; i++) byId[cardId(deck[i])] = deck[i];
  return (out: Card[]) => {
    for (let attempt = 0; attempt < 24; attempt++) {
      const idBase = (lo + Math.floor(fastRandom() * span)) * res.holeCount;
      let ok = true;
      for (let k = 0; k < res.holeCount; k++)
        if (!byId[res.cardIds[idBase + k]]) {
          ok = false;
          break;
        }
      if (!ok) continue;
      for (let k = 0; k < res.holeCount; k++) out[k] = byId[res.cardIds[idBase + k]]!;
      return true;
    }
    return false;
  };
}

export function placeOmahaBandCombo(
  deck: Card[],
  windowStart: number,
  n: number,
  band: [number, number],
  holeCount: number,
  isHiLo: boolean
): boolean {
  const key = `${holeCount}${isHiLo ? 'h' : ''}`;
  let rv = omahaReservoirs.get(key);
  if (!rv) {
    rv = buildOmahaReservoir(holeCount, isHiLo);
    omahaReservoirs.set(key, rv);
  }
  omahaReservoirReads++;
  const size = rv.scores.length;
  // Percentile (CDF-index) mapping, clamped to a legal slice.
  const lo = Math.max(0, Math.min(size - 1, Math.floor(clamp01(band[0]) * size)));
  const hi = Math.max(lo + 1, Math.min(size, Math.ceil(clamp01(band[1]) * size)));
  if (band[0] > 1 || band[1] < 0 || band[1] <= band[0]) return false;
  const span = hi - lo;

  cardAvail.fill(0);
  for (let i = windowStart; i < n; i++) cardAvail[cardId(deck[i])] = 1;

  for (let attempt = 0; attempt < 24; attempt++) {
    const idx = lo + Math.floor(fastRandom() * span);
    const idBase = idx * rv.holeCount;
    let ok = true;
    for (let k = 0; k < rv.holeCount; k++) {
      if (!cardAvail[rv.cardIds[idBase + k]]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    // Swap by CARD ID, not object identity — the deck's card objects are not
    // guaranteed to be the reservoir's references, and an identity mismatch
    // here would silently leave the uniform window in place while reporting
    // success (the exact shape of silent failure this codebase hunts).
    for (let k = 0; k < rv.holeCount; k++) {
      const wantId = rv.cardIds[idBase + k];
      const slot = windowStart + k;
      if (cardId(deck[slot]) === wantId) continue;
      for (let j = slot + 1; j < n; j++) {
        if (cardId(deck[j]) === wantId) {
          const t = deck[slot];
          deck[slot] = deck[j];
          deck[j] = t;
          break;
        }
      }
    }
    return true;
  }
  return false;
}

type OmahaPressurePool = { reservoir: OmahaReservoir; indices: number[] };
const omahaPressurePools = new Map<string, OmahaPressurePool>();

/** Draw uniformly from the existing percentile reservoir intersected with the
 * public made/draw requirement and the physically available cards. The pool
 * knows only the current public board, never a sampled future runout. A
 * bounded fast path has an exact finite scan fallback, so four missed draws
 * cannot silently turn the declared value range back into air. */
export function placeOmahaPressureCombo(
  deck: Card[],
  windowStart: number,
  n: number,
  band: [number, number] | null,
  holeCount: number,
  board: Card[],
  minCat: number,
  drawMinCat: number
): boolean {
  if (
    ![4, 5, 6].includes(holeCount) ||
    windowStart < 0 ||
    n > deck.length ||
    n - windowStart < holeCount
  )
    return false;
  const key = `${holeCount}`;
  let reservoir = omahaReservoirs.get(key);
  if (!reservoir) {
    reservoir = buildOmahaReservoir(holeCount, false);
    omahaReservoirs.set(key, reservoir);
  }
  omahaReservoirReads++;
  const size = reservoir.scores.length;
  const range = band ?? [0, 1];
  if (!range.every(Number.isFinite) || range[1] <= range[0] || range[0] >= 1 || range[1] <= 0)
    return false;
  const lo = Math.max(0, Math.min(size - 1, Math.floor(clamp01(range[0]) * size)));
  const hi = Math.max(lo + 1, Math.min(size, Math.ceil(clamp01(range[1]) * size)));
  const publicKey = board.map(cardKey).sort().join('|');
  const poolKey = `${key}:${lo}:${hi}:${minCat}:${drawMinCat}:${publicKey}`;
  let pool = omahaPressurePools.get(poolKey);
  if (!pool) {
    const publicCards = new Set(board.map(cardId));
    const indices: number[] = [];
    const scratch = new Array<Card>(holeCount);
    const cIds = reservoir.cardIds;
    for (let i = lo; i < hi; i++) {
      const base = i * holeCount;
      let collided = false;
      for (let k = 0; k < holeCount; k++) {
        const cid = cIds[base + k];
        if (publicCards.has(cid)) {
          collided = true;
          break;
        }
        scratch[k] = CARD_BY_ID[cid];
      }
      if (collided) continue;
      const category = omahaQuickCategory(scratch, board);
      if (category >= minCat || (category >= drawMinCat && omahaStrongDrawShape(scratch, board)))
        indices.push(i);
    }
    pool = { reservoir, indices };
    omahaPressurePools.set(poolKey, pool);
    if (omahaPressurePools.size > 32)
      omahaPressurePools.delete(omahaPressurePools.keys().next().value!);
  }
  if (pool.indices.length === 0) return false;
  cardAvail.fill(0);
  for (let i = windowStart; i < n; i++) cardAvail[cardId(deck[i])] = 1;
  const hc = pool.reservoir.holeCount;
  const cIds = pool.reservoir.cardIds;
  const available = (index: number): boolean => {
    const base = index * hc;
    for (let k = 0; k < hc; k++) {
      if (cardAvail[cIds[base + k]] !== 1) return false;
    }
    return true;
  };
  let selected = -1;
  for (let attempt = 0; attempt < 24; attempt++) {
    const index = pool.indices[Math.floor(fastRandom() * pool.indices.length)];
    if (available(index)) {
      selected = index;
      break;
    }
  }
  if (selected < 0) {
    // Uniform reservoir sampling across every remaining supported combo;
    // never choose the first surviving combo or accept an unsupported one.
    let seen = 0;
    for (const index of pool.indices)
      if (available(index) && fastRandom() < 1 / ++seen) selected = index;
  }
  if (selected < 0) return false;
  const selBase = selected * hc;
  for (let k = 0; k < hc; k++) {
    const want = cIds[selBase + k];
    const slot = windowStart + k;
    if (cardId(deck[slot]) === want) continue;
    for (let j = slot + 1; j < n; j++) {
      if (cardId(deck[j]) !== want) continue;
      const previous = deck[slot];
      deck[slot] = deck[j];
      deck[j] = previous;
      break;
    }
  }
  return true;
}

/**
 * ═══ V44 SECOND LOOK (2026-09-05) ═══ the equity depth multiplier.
 *
 * Every live decision runs its Monte Carlo at 120-450 iterations to stay
 * under the 15 ms budget, then the horse sits for 0.7-8 s of think time
 * doing nothing. At 120 iterations a 50% estimate carries +/-4.6 points of
 * standard error, and the V40 caps it feeds sit 2-4 points apart. The
 * budget the decision needs is the budget the think time already spends.
 *
 * The engine replays a close decision inside its think time with this
 * multiplier raised (HorseLogic.decide reads opts.deepEquity and brackets
 * the call), so the same code path runs at 6x the sample and a marginal
 * call or fold can be overturned before the action fires. Module state,
 * like the RNG: decisions are synchronous and never interleave.
 */
let equityDepth = 1;

export function setEquityDepth(mult: number): void {
  equityDepth = mult >= 1 && isFinite(mult) ? mult : 1;
}

export function currentEquityDepth(): number {
  return equityDepth;
}

/**
 * THE SAMPLE THE GOVERNOR ACTUALLY ALLOWED on the last simulateEquity call.
 *
 * `equityGovernor.scale` says what the governor DECIDED. This says what the
 * one function that spends the core actually got, after the scale, the floor
 * and the banded-Omaha trim - which is the only place the decision becomes
 * work, and the only number that can prove the governor is still connected to
 * anything.
 *
 * It exists because the test that proved that used to be a stopwatch: it timed
 * 20 iterations at full precision against 20 at the floor and required the
 * second to be under 60% of the first. On a 16-core runner shared by twelve
 * jobs, the measured ratio on 2026-09-07 was 0.69 and it failed the whole
 * server suite on an unrelated branch. Best-of-three and a warm-up pass had
 * already been added and did not save it, because per-call fixed cost (deck
 * construction, allocation) dominates a 90-iteration sample and varies with
 * whoever else is on the box. The quantity being asserted was never
 * milliseconds; it was iterations.
 */
let lastEquitySampleSize = 0;

/** Iterations granted to the most recent simulateEquity call. */
export function equitySampleSizeOfLastCall(): number {
  return lastEquitySampleSize;
}

/**
 * Running totals of the work simulateEquity has done in this process: calls
 * and the iterations they were granted after every trim. Monotonic, never
 * reset; a reader takes two snapshots and subtracts. Phase 6C replay reports
 * the difference around one decision as that decision's equity work.
 */
let equityCallsTotal = 0;
let equitySamplesTotal = 0;
export function equityWorkCounters(): { calls: number; samples: number } {
  return { calls: equityCallsTotal, samples: equitySamplesTotal };
}

/** One range-conditioned showdown sampled inside the canonical equity pass. */
export interface HorseEquityOutcomeSample {
  continuationStreets?: TournamentContinuationStreet[];
  heroHigh: number;
  opponentHigh: number[];
  /** Opponent strength at the decision point, before sampled future cards. */
  opponentDecisionStrength: number[];
  /** Lower is better; null means no qualifying low. */
  heroLow: number | null;
  opponentLow: Array<number | null>;
}

/**
 * Optional Phase 7 out-parameter. Capturing scores in the loop avoids a
 * second Monte Carlo pass and lets action utility settle each side pot, tie,
 * board, and continuing-player subset rather than reverse-engineering all of
 * that from one scalar equity.
 */
export interface HorseEquityOutcomeCollector {
  captureContinuation?: boolean;
  maxSamples: number;
  samples: HorseEquityOutcomeSample[];
}

// isPlo45High (the PLO4/PLO5 high-only scope of the 2026-11-19 batch) lives in HorsePlo45High.ts; re-exported here.
export { isPlo45High };

/**
 * omahaBandFallbackInBandUnit (default OFF; CORE-LAND 2026-11-20 after lane DEPTH-GRADE): whether the PLO4/PLO5
 * high fallback below measures in the band's percentile unit. Set by HorseLogic.decide from the decision's options
 * for the length of the decision and restored after it; every other caller sees the live default (off: the raw
 * score, the baseline every live decision was made under). Exact replay: with it on, two very strong hands
 * (60178985 turn, 60167078 flop) lose the value raise the reference brain chose live (v53 pressure value raise,
 * priced raise kept) and 5 of 56 recorded PLO5 decisions move, with no real-card grade yet, so the unit change
 * ships behind a switch instead of as a no-switch delta.
 */
let omahaBandFallbackInBandUnitOn = false;
/** Sets the decision-scoped flag and returns the previous value (to restore). */
export function setOmahaBandFallbackInBandUnit(on: boolean): boolean {
  const prev = omahaBandFallbackInBandUnitOn;
  omahaBandFallbackInBandUnitOn = on;
  return prev;
}

/**
 * The strength an Omaha band hand is measured in by simulateEquity's rejection fallback. AUDIT-FILES-B (2026-11-19):
 * the band is percentile-intent, so PLO4/PLO5 high measure the percentile (with omahaBandFallbackInBandUnit on);
 * every other Omaha game (PLO6, hi-lo), and PLO4/PLO5 with the option off, keep the raw score exactly as before.
 */
export function omahaBandFallbackScore(cards: Card[], vi: VariantInfo): number {
  return omahaBandFallbackInBandUnitOn && isPlo45High(vi)
    ? omahaPreflopPercentile(cards, vi.isHiLo)
    : omahaPreflopScore(cards, vi.isHiLo);
}

// Reusable scratch typed arrays for zero-allocation NLH/Short-Deck 2-card simulateEquity.
const simKnownFlags = new Uint8Array(64);
const simDeckIds = new Uint8Array(52);
const simDeckPos = new Int8Array(64);
const simBoardIds = new Uint8Array(5);
const simBandLo = new Int32Array(16);
const simBandHi = new Int32Array(16);
const simInitBoardBits: HoldemBoardBits = {
  once: 0,
  twice: 0,
  thrice: 0,
  four: 0,
  sm0: 0,
  sm1: 0,
  sm2: 0,
  sm3: 0,
  sc0: 0,
  sc1: 0,
  sc2: 0,
  sc3: 0,
  count: 0,
};
const simTrialBoardBits: HoldemBoardBits = {
  once: 0,
  twice: 0,
  thrice: 0,
  four: 0,
  sm0: 0,
  sm1: 0,
  sm2: 0,
  sm3: 0,
  sc0: 0,
  sc1: 0,
  sc2: 0,
  sc3: 0,
  count: 0,
};
const simTurnBoardBits: HoldemBoardBits = {
  once: 0,
  twice: 0,
  thrice: 0,
  four: 0,
  sm0: 0,
  sm1: 0,
  sm2: 0,
  sm3: 0,
  sc0: 0,
  sc1: 0,
  sc2: 0,
  sc3: 0,
  count: 0,
};
const FULL_DECK_IDS = new Uint8Array(FULL_DECK.length);
for (let i = 0; i < FULL_DECK.length; i++) FULL_DECK_IDS[i] = cardId(FULL_DECK[i]);
const SHORT_DECK_IDS = new Uint8Array(SHORT_DECK_CARDS.length);
for (let i = 0; i < SHORT_DECK_CARDS.length; i++) SHORT_DECK_IDS[i] = cardId(SHORT_DECK_CARDS[i]);
const V7_THRESHOLDS = [0.18, 0.3, 0.42, 0.52, 0.62, 0.8] as const;

/**
 * Monomorphic, zero-allocation NLH / Short-Deck 2-card Monte Carlo kernel.
 * 100% bit-identical to the generic simulateEquity loop (same deck order, same
 * fastRandom() draw sequence, same board-contact / V62 / V66 / V67 placement,
 * same adaptive checkpoints, same outcomeOut & rangeUse receipts).
 * Returns null if any input card is malformed so the generic path handles it.
 */
function simulateEquityHoldemFast(
  holeCards: Card[],
  boardCards: Card[],
  numOpponents: number,
  shortDeck: boolean,
  iterations: number,
  oppBands: Array<[number, number] | null> | undefined,
  adaptive: boolean | undefined,
  splitOut: HiLoSplit | undefined,
  oppReads: Array<OppPostflopRead | null> | undefined,
  outcomeOut: HorseEquityOutcomeCollector | undefined,
  knownDeadCards: readonly Card[],
  rangeUse: HorseRangeSampleUse | undefined
): number | null {
  const heroId0 = holdemCardId(holeCards[0]);
  const heroId1 = holdemCardId(holeCards[1]);
  if (heroId0 < 0 || heroId1 < 0) return null;
  const boardLen = boardCards.length;
  if (boardLen > 5) return null;

  simKnownFlags.fill(0);
  simKnownFlags[heroId0] = 1;
  simKnownFlags[heroId1] = 1;
  for (let i = 0; i < boardLen; i++) {
    const bid = holdemCardId(boardCards[i]);
    if (bid < 0) return null;
    simKnownFlags[bid] = 1;
    simBoardIds[i] = bid;
  }
  for (let i = 0; i < knownDeadCards.length; i++) {
    const did = holdemCardId(knownDeadCards[i]);
    if (did < 0) return null;
    simKnownFlags[did] = 1;
  }

  const baseIds = shortDeck ? SHORT_DECK_IDS : FULL_DECK_IDS;
  let n = 0;
  simDeckPos.fill(-1);
  for (let i = 0; i < baseIds.length; i++) {
    const id = baseIds[i];
    if (simKnownFlags[id] === 0) {
      simDeckIds[n] = id;
      simDeckPos[id] = n;
      n++;
    }
  }

  const boardNeeded = 5 - boardLen;
  const cardsNeeded = boardNeeded + numOpponents * 2;
  if (n < cardsNeeded) {
    if (rangeUse) rangeUse.invalidDeck = true;
    return 0.5;
  }

  // V62 / V66 / V67 stratum indexes (built once per call).
  let v62Indexes: Array<V62StratumIndex | null> | null = null;
  const raisePolar66Board = boardLen >= 3 && boardLen <= 4;
  if (oppReads && boardLen >= 3) {
    for (let o = 0; o < numOpponents; o++) {
      const read = oppReads[o];
      if (!read) continue;
      if (
        !(read.riverPolar === true && boardLen === 5) &&
        !(read.raisePolar66 === true && raisePolar66Board) &&
        !(read.raisePolar67 === true && boardLen === 5)
      )
        continue;
      if (!v62Indexes) v62Indexes = new Array<V62StratumIndex | null>(numOpponents).fill(null);
      v62Indexes[o] = buildV62StratumIndex(
        oppBands ? (oppBands[o] ?? null) : null,
        boardCards,
        [...holeCards, ...knownDeadCards],
        shortDeck,
        read.riverPolar === true && boardLen === 5 ? v62RiverBettorClass : v62ValueClass
      );
    }
  }

  // Precompute band [lo, hi) bounds once per opponent instead of binary-searching every iteration.
  let tbl: ComboTable | null = null;
  const bandLo = numOpponents <= 16 ? simBandLo : new Int32Array(numOpponents);
  const bandHi = numOpponents <= 16 ? simBandHi : new Int32Array(numOpponents);
  if (oppBands || v62Indexes) {
    tbl = comboTable(shortDeck);
  }
  if (oppBands && tbl) {
    for (let o = 0; o < numOpponents; o++) {
      const b = oppBands[o];
      if (b) {
        bandLo[o] = lowerBound(tbl.scores, b[0]);
        bandHi[o] = lowerBound(tbl.scores, b[1] + 1e-12);
      } else {
        bandLo[o] = -1;
        bandHi[o] = -1;
      }
    }
  }

  // Precompute current-board bitmask state + score once for connectsBoard2Ids.
  packHoldemBoardBits(simBoardIds, boardLen, simInitBoardBits);
  const initBoardScore = boardLen > 0 ? scoreHoldemFromBoardBits(simInitBoardBits, shortDeck) : 0;
  const initBoardCat = Math.floor(initBoardScore / 0x100000);

  const preflopTbl = outcomeOut ? getHoldemPreflopTable(shortDeck) : null;
  const maxOutcomeSamples = outcomeOut ? Math.max(0, Math.floor(outcomeOut.maxSamples)) : 0;
  const maxContSamples =
    outcomeOut?.captureContinuation && !shortDeck && boardLen >= 3
      ? Math.min(outcomeOut.maxSamples, CONTINUATION_POLICY.maxOutcomeSamples)
      : 0;
  const heroPreflopCont =
    maxContSamples > 0 ? getHoldemPreflopTable(false)[heroId0 * 52 + heroId1] : 0;

  let cp0 = -1;
  let cp1 = -1;
  let cp2 = -1;
  if (adaptive) {
    let a = Math.max(30, Math.floor(iterations * 0.4));
    let b = Math.floor(iterations * 0.65);
    let c = Math.floor(iterations * 0.85);
    if (a > b) {
      const t = a;
      a = b;
      b = t;
    }
    if (b > c) {
      const t = b;
      b = c;
      c = t;
    }
    if (a > b) {
      const t = a;
      a = b;
      b = t;
    }
    cp0 = a;
    cp1 = b;
    cp2 = c;
  }

  let score = 0;
  let done = 0;

  for (let iter = 0; iter < iterations; iter++) {
    // Partial Fisher-Yates maintaining O(1) simDeckPos inverse index.
    for (let i = 0; i < cardsNeeded; i++) {
      const j = i + Math.floor(fastRandom() * (n - i));
      const di = simDeckIds[i];
      const dj = simDeckIds[j];
      simDeckIds[i] = dj;
      simDeckIds[j] = di;
      simDeckPos[dj] = i;
      simDeckPos[di] = j;
    }

    let dealIdx = 0;
    for (let i = boardLen; i < 5; i++) simBoardIds[i] = simDeckIds[dealIdx++];

    // Pack the 5-card trial board ONCE for hero + all opponents.
    packHoldemBoardBits(simBoardIds, 5, simTrialBoardBits);
    const heroHi = scoreHoldemPlus2Ids(simTrialBoardBits, heroId0, heroId1, shortDeck);

    let heroBestHi = true;
    let hiTies = 1;
    const captureOutcome =
      outcomeOut !== undefined && outcomeOut.samples.length < maxOutcomeSamples;
    const captureCont = maxContSamples > 0 && outcomeOut!.samples.length < maxContSamples;

    let opponentHigh: number[] | null = null;
    let opponentDecisionStrength: number[] | null = null;
    let opponentLow: Array<number | null> | null = null;
    let continuationStreets: TournamentContinuationStreet[] | null = null;
    let turnBoardScore = 0;
    let turnBoardCat = 0;
    let riverBoardScore = 0;
    let riverBoardCat = 0;

    if (captureOutcome) {
      opponentHigh = [];
      opponentDecisionStrength = [];
      opponentLow = [];
    }
    if (captureCont) {
      continuationStreets = [];
      // Flop (if boardLen === 3): reuse simInitBoardBits/initBoardScore/initBoardCat.
      if (boardLen === 3) {
        const c3 = connectsBoard2Ids(
          heroId0,
          heroId1,
          simInitBoardBits,
          initBoardScore,
          initBoardCat,
          3,
          false
        );
        continuationStreets.push({
          street: 'flop',
          heroStrength: continuationStrength(c3, heroPreflopCont),
          opponentStrength: [],
        });
        packHoldemBoardBits(simBoardIds, 4, simTurnBoardBits);
        turnBoardScore = scoreHoldemFromBoardBits(simTurnBoardBits, false);
        turnBoardCat = Math.floor(turnBoardScore / 0x100000);
        const c4 = connectsBoard2Ids(
          heroId0,
          heroId1,
          simTurnBoardBits,
          turnBoardScore,
          turnBoardCat,
          4,
          false
        );
        continuationStreets.push({
          street: 'turn',
          heroStrength: continuationStrength(c4, heroPreflopCont),
          opponentStrength: [],
        });
      } else if (boardLen === 4) {
        const c4 = connectsBoard2Ids(
          heroId0,
          heroId1,
          simInitBoardBits,
          initBoardScore,
          initBoardCat,
          4,
          false
        );
        continuationStreets.push({
          street: 'turn',
          heroStrength: continuationStrength(c4, heroPreflopCont),
          opponentStrength: [],
        });
      }
      if (boardLen === 5) {
        riverBoardScore = initBoardScore;
        riverBoardCat = initBoardCat;
      } else {
        riverBoardScore = scoreHoldemFromBoardBits(simTrialBoardBits, false);
        riverBoardCat = Math.floor(riverBoardScore / 0x100000);
      }
      const c5 = connectsBoard2IdsScored(
        heroId0,
        heroId1,
        simTrialBoardBits,
        heroHi,
        riverBoardScore,
        riverBoardCat,
        5,
        false
      );
      continuationStreets.push({
        street: 'river',
        heroStrength: continuationStrength(c5, heroPreflopCont),
        opponentStrength: [],
      });
    }

    for (let o = 0; o < numOpponents; o++) {
      if (rangeUse) rangeUse.reachedMask |= 1 << o;
      const windowStart = dealIdx;
      let oppId0 = simDeckIds[windowStart];
      let oppId1 = simDeckIds[windowStart + 1];
      dealIdx += 2;

      const band = oppBands ? oppBands[o] : null;
      if (band) {
        if (rangeUse) rangeUse.bandMask |= 1 << o;
        if (placeBandComboFast(simDeckIds, simDeckPos, windowStart, tbl!, bandLo[o], bandHi[o])) {
          oppId0 = simDeckIds[windowStart];
          oppId1 = simDeckIds[windowStart + 1];
        }
      }

      const read = oppReads ? oppReads[o] : null;
      if (read && boardLen >= 3) {
        if (read.aggrW > 0) {
          if (rangeUse) {
            rangeUse.conditionedMask |= 1 << o;
            rangeUse.bigBetMask |= 1 << o;
          }
          const full = read.fullBet === true;
          const wantCat = read.bigBet || (full && read.raised === true) ? 3 : 2;
          const pConnect = full
            ? 0.9
            : Math.min(0.9, (read.bigBet ? 0.55 : 0.4) + read.aggrW * 2.2);
          const tries = read.bigBet || full ? 4 : 3;
          for (let t = 0; t < tries; t++) {
            if (
              connectsBoard2Ids(
                oppId0,
                oppId1,
                simInitBoardBits,
                initBoardScore,
                initBoardCat,
                boardLen,
                shortDeck
              ) >= wantCat
            )
              break;
            if (fastRandom() >= pConnect) break;
            if (
              !(
                band &&
                placeBandComboFast(simDeckIds, simDeckPos, windowStart, tbl!, bandLo[o], bandHi[o])
              )
            ) {
              for (let k = 0; k < 2; k++) {
                const slot = windowStart + k;
                const j = slot + Math.floor(fastRandom() * (n - slot));
                const ds = simDeckIds[slot];
                const dj = simDeckIds[j];
                simDeckIds[slot] = dj;
                simDeckIds[j] = ds;
                simDeckPos[dj] = slot;
                simDeckPos[ds] = j;
              }
            }
            oppId0 = simDeckIds[windowStart];
            oppId1 = simDeckIds[windowStart + 1];
          }
        } else if (read.checked >= 1) {
          if (rangeUse) rangeUse.conditionedMask |= 1 << o;
          const cat = connectsBoard2Ids(
            oppId0,
            oppId1,
            simInitBoardBits,
            initBoardScore,
            initBoardCat,
            boardLen,
            shortDeck
          );
          if (cat >= 4 && fastRandom() < 0.55 + Math.min(0.25, read.checked * 0.12)) {
            if (
              !(
                band &&
                placeBandComboFast(simDeckIds, simDeckPos, windowStart, tbl!, bandLo[o], bandHi[o])
              )
            ) {
              for (let k = 0; k < 2; k++) {
                const slot = windowStart + k;
                const j = slot + Math.floor(fastRandom() * (n - slot));
                const ds = simDeckIds[slot];
                const dj = simDeckIds[j];
                simDeckIds[slot] = dj;
                simDeckIds[j] = ds;
                simDeckPos[dj] = slot;
                simDeckPos[ds] = j;
              }
            }
            oppId0 = simDeckIds[windowStart];
            oppId1 = simDeckIds[windowStart + 1];
          }
        }

        if (read.riverPolar === true && boardLen === 5) {
          const index62 = v62Indexes ? v62Indexes[o] : null;
          if (index62) {
            const target62 = v62TargetClass(v62SizeClass(read), fastRandom(), fastRandom());
            if (placeV62ComboFast(simDeckIds, simDeckPos, windowStart, tbl!, index62, target62)) {
              oppId0 = simDeckIds[windowStart];
              oppId1 = simDeckIds[windowStart + 1];
            }
          }
        }
        if (read.raisePolar66 === true && raisePolar66Board) {
          const index66 = v62Indexes ? v62Indexes[o] : null;
          if (index66) {
            const street66 = boardLen === 4 ? 1 : 0;
            const target66 =
              read.raiseValueHeavy === true && street66 === 1
                ? styleValueRaiseTargetClass(0, fastRandom(), fastRandom())
                : v66RaiseTargetClass(street66, fastRandom(), fastRandom());
            if (placeV62ComboFast(simDeckIds, simDeckPos, windowStart, tbl!, index66, target66)) {
              oppId0 = simDeckIds[windowStart];
              oppId1 = simDeckIds[windowStart + 1];
            }
          }
        }
        if (read.raisePolar67 === true && boardLen === 5) {
          const index67 = v62Indexes ? v62Indexes[o] : null;
          if (index67) {
            const target67 =
              read.raiseValueHeavy === true
                ? styleValueRaiseTargetClass(1, fastRandom(), fastRandom())
                : v67RiverRaiseTargetClass(fastRandom(), fastRandom());
            if (placeV62ComboFast(simDeckIds, simDeckPos, windowStart, tbl!, index67, target67)) {
              oppId0 = simDeckIds[windowStart];
              oppId1 = simDeckIds[windowStart + 1];
            }
          }
        }
      }

      const oppHi = scoreHoldemPlus2Ids(simTrialBoardBits, oppId0, oppId1, shortDeck);
      if (oppHi > heroHi) heroBestHi = false;
      else if (oppHi === heroHi) hiTies++;

      if (captureOutcome) {
        opponentHigh!.push(oppHi);
        const oppPreflop = preflopTbl![oppId0 * 52 + oppId1];
        if (boardLen < 3) {
          opponentDecisionStrength!.push(oppPreflop);
        } else {
          const made =
            connectsBoard2Ids(
              oppId0,
              oppId1,
              simInitBoardBits,
              initBoardScore,
              initBoardCat,
              boardLen,
              shortDeck
            ) / 10;
          opponentDecisionStrength!.push(clamp01(oppPreflop * 0.2 + made * 0.8));
        }
        if (continuationStreets !== null) {
          let csIdx = 0;
          if (boardLen === 3) {
            const c3 = connectsBoard2Ids(
              oppId0,
              oppId1,
              simInitBoardBits,
              initBoardScore,
              initBoardCat,
              3,
              false
            );
            continuationStreets[csIdx++].opponentStrength.push(
              continuationStrength(c3, oppPreflop)
            );
            const c4 = connectsBoard2Ids(
              oppId0,
              oppId1,
              simTurnBoardBits,
              turnBoardScore,
              turnBoardCat,
              4,
              false
            );
            continuationStreets[csIdx++].opponentStrength.push(
              continuationStrength(c4, oppPreflop)
            );
          } else if (boardLen === 4) {
            const c4 = connectsBoard2Ids(
              oppId0,
              oppId1,
              simInitBoardBits,
              initBoardScore,
              initBoardCat,
              4,
              false
            );
            continuationStreets[csIdx++].opponentStrength.push(
              continuationStrength(c4, oppPreflop)
            );
          }
          const c5 = connectsBoard2IdsScored(
            oppId0,
            oppId1,
            simTrialBoardBits,
            oppHi,
            riverBoardScore,
            riverBoardCat,
            5,
            false
          );
          continuationStreets[csIdx].opponentStrength.push(continuationStrength(c5, oppPreflop));
        }
        opponentLow!.push(null);
      } else if (!heroBestHi && !outcomeOut) {
        break;
      }
    }

    if (captureOutcome) {
      outcomeOut!.samples.push({
        heroHigh: heroHi,
        opponentHigh: opponentHigh!,
        opponentDecisionStrength: opponentDecisionStrength!,
        heroLow: null,
        opponentLow: opponentLow!,
        ...(continuationStreets !== null && continuationStreets.length > 0
          ? { continuationStreets }
          : {}),
      });
    }

    const hiShare = heroBestHi ? 1 / hiTies : 0;
    score += hiShare;
    if (splitOut) {
      splitOut.hi += hiShare;
      if (hiShare >= 0.999) splitOut.scoop++;
    }
    done = iter + 1;

    if (adaptive && (done === cp0 || done === cp1 || done === cp2)) {
      const eq = score / done;
      const se = Math.sqrt(Math.max(1e-6, eq * (1 - eq)) / done);
      let minDist = Infinity;
      for (let t = 0; t < V7_THRESHOLDS.length; t++) {
        const d = Math.abs(eq - V7_THRESHOLDS[t]);
        if (d < minDist) minDist = d;
      }
      if (minDist > 3.5 * se) return finalizeSplit(splitOut, done, eq, rangeUse);
    }
  }

  return finalizeSplit(splitOut, done, score / done, rangeUse);
}

export function simulateEquity(
  holeCards: Card[],
  boardCards: Card[],
  numOpponents: number,
  vi: VariantInfo,
  iterations: number,
  // V3: optional per-opponent preflop-strength bands (from HorseMind range
  // reads). When provided, opponent hole cards are REJECTION-SAMPLED from the
  // band instead of dealt uniformly — equity vs their actual range, not vs
  // random. null entries fall back to uniform sampling.
  oppBands?: Array<[number, number] | null>,
  // V7: adaptive early exit — stop sampling once the estimate is far from
  // every decision threshold (3 standard errors). Cuts typical latency 2-3x
  // and banks the headroom for the decisions that are actually close.
  adaptive?: boolean,
  // V8: hi-lo decomposition accumulator (plo8 only) — filled in the SAME
  // loop, so the scoop/quarter read costs nothing extra.
  splitOut?: HiLoSplit,
  // V12: board-contact conditioning per opponent (NLH family only).
  oppReads?: Array<OppPostflopRead | null>,
  // Phase 7: bounded raw showdown outcomes from this same conditioned pass.
  outcomeOut?: HorseEquityOutcomeCollector,
  // A hero's known discard stays out of every future board and opponent hand.
  // Callers may provide only cards already known to that decision's owner.
  knownDeadCards: readonly Card[] = [],
  rangeUse?: HorseRangeSampleUse
): number {
  // horseEstimatesAreSeededPerNode: inside a node frame the sample is seeded by (node, site, inputs); the
  // accumulators (splitOut, outcomeOut, rangeUse) are outputs, not inputs. Off: not entered.
  if (estimateEntryWanted())
    return estimateEntry(
      ESTIMATE_SITE.SIM,
      [
        holeCards,
        boardCards,
        numOpponents,
        vi,
        iterations,
        oppBands,
        adaptive,
        oppReads,
        knownDeadCards,
      ],
      () =>
        simulateEquity(
          holeCards,
          boardCards,
          numOpponents,
          vi,
          iterations,
          oppBands,
          adaptive,
          splitOut,
          oppReads,
          outcomeOut,
          knownDeadCards,
          rangeUse
        ),
      (e) => e
    );
  // V3 perf: banded Omaha sampling adds rejection-scoring cost; trim the
  // iteration count to stay inside the per-decision millisecond budget.
  // 2026-09-04 EQUITY LOAD GOVERNOR: the one choke point every Monte Carlo
  // read goes through. When the event loop is saturated (measured: 90% of
  // the core in this function's callees), the sample shrinks so the table -
  // every seat on it - stops waiting on horse arithmetic. See
  // EquityLoadGovernor.ts for the measurement and the scale table.
  // V44: the second look multiplies BEFORE the governor, so a saturated
  // loop still wins; the governor's floor is the governor's floor.
  // Seeded preflop cache misses run at canonical baseIterations (bypassing transient depth/governor scaling)
  // so the process-lifetime cache is never polluted by load spikes or deep second looks.
  if (!preflopCanonicalBudget && equityDepth > 1) iterations = Math.floor(iterations * equityDepth);
  const govScale = preflopCanonicalBudget ? 1 : equityGovernor.current();
  if (!preflopCanonicalBudget) iterations = governedIterations(iterations, govScale);
  if (oppBands && vi.isOmaha) {
    // V13: the trim was HALVING the sample in exactly the spots that matter
    // most — multiway banded pots — and the measured cost was severe. Run to
    // run, a banded 4-opponent PLO estimate moved by 2sd = 6.5 to 10.4
    // percentage points, against strategy tiers only 10 to 12 points apart:
    // a PLO decision could land in a different tier from the RNG alone, and
    // the difficultyHint "tank on close spots" read was measuring noise.
    // Measured latency at the untrimmed count is 11-13 ms against a 25 ms
    // budget, so the trim was buying headroom the engine did not need.
    // Softened to a light trim for the widest multiway case only.
    //
    // ── THE FLOOR BELOW USED TO OUTRANK THE GOVERNOR (fixed 2026-09-07) ────
    // `Math.max(120, ...)` runs AFTER governedIterations, so on a saturated
    // loop it RAISED the banded-Omaha sample back to 120 — double the
    // governor's own floor of 60. The comment fourteen lines up says "the
    // governor's floor is the governor's floor", and for the single most
    // expensive path in the profile it was not: `scoreOmahaHi` (12.4%),
    // `placeOmahaBandCombo` (3.6%), `scoreOmahaHiPartial` and
    // `omahaQuickCategory` are all reached through here, and Omaha was 52% of
    // the fleet's hands on the day this was measured. The V13 floor exists to
    // buy PRECISION out of headroom the engine has; when the governor says
    // there is no headroom, there is none to spend. So the floor still applies
    // at full precision and the trim still trims — it simply may no longer
    // raise the count above what the governor just allowed.
    const bandFloor =
      govScale >= 1
        ? BANDED_OMAHA_FLOOR_ITERATIONS
        : Math.min(BANDED_OMAHA_FLOOR_ITERATIONS, iterations);
    iterations = Math.max(bandFloor, Math.floor(iterations * (numOpponents >= 3 ? 0.85 : 1)));
  }
  // Recorded after every trim, so it is the budget actually spent rather than
  // the one requested. See equitySampleSizeOfLastCall above.
  lastEquitySampleSize = iterations;
  equityCallsTotal++;
  equitySamplesTotal += iterations;

  if (!vi.isOmaha && !vi.isHiLo && holeCards.length === 2 && boardCards.length <= 5) {
    const fast = simulateEquityHoldemFast(
      holeCards,
      boardCards,
      numOpponents,
      vi.isShortDeck,
      iterations,
      oppBands,
      adaptive,
      splitOut,
      oppReads,
      outcomeOut,
      knownDeadCards,
      rangeUse
    );
    if (fast !== null) return fast;
  }

  const known = new Set<string>();
  for (const c of holeCards) known.add(cardKey(c));
  for (const c of boardCards) known.add(cardKey(c));
  for (const c of knownDeadCards) known.add(cardKey(c));

  const base = vi.isShortDeck ? SHORT_DECK_CARDS : FULL_DECK;
  const deck = base.filter((c) => !known.has(cardKey(c)));

  const boardNeeded = 5 - boardCards.length;
  // Opponents hold as many cards as the hero currently does (pineapple horses
  // hold 3 preflop but 2 after the discard — opponents mirror that).
  const oppHole = vi.isOmaha ? vi.holeCount : holeCards.length;
  const cardsNeeded = boardNeeded + numOpponents * oppHole;
  if (deck.length < cardsNeeded || holeCards.length < 2) {
    if (rangeUse) rangeUse.invalidDeck = true;
    return 0.5;
  }
  // V62: one exact stratum index per river bettor for this call.
  // V66: the same exact index for a flop/turn raiser over the hero's wager.
  let v62Indexes: Array<V62StratumIndex | null> | null = null;
  const raisePolar66Board = boardCards.length >= 3 && boardCards.length <= 4;
  if (oppReads && !vi.isOmaha && boardCards.length >= 3 && oppHole === 2) {
    for (let o = 0; o < numOpponents; o++) {
      const read = oppReads[o];
      if (!read) continue;
      if (
        !(read.riverPolar === true && boardCards.length === 5) &&
        !(read.raisePolar66 === true && raisePolar66Board) &&
        !(read.raisePolar67 === true && boardCards.length === 5)
      )
        continue;
      if (!v62Indexes) v62Indexes = new Array<V62StratumIndex | null>(numOpponents).fill(null);
      v62Indexes[o] = buildV62StratumIndex(
        oppBands ? (oppBands[o] ?? null) : null,
        boardCards,
        [...holeCards, ...knownDeadCards],
        vi.isShortDeck,
        // V62 draws a river bettor by the board-relative class; V66 / V67
        // (a raise over hero's own wager) keep v62ValueClass.
        read.riverPolar === true && boardCards.length === 5 ? v62RiverBettorClass : v62ValueClass
      );
    }
  }

  let score = 0; // pot share accumulated across iterations
  const n = deck.length;
  const board: Card[] = new Array(5);
  for (let i = 0; i < boardCards.length; i++) board[i] = boardCards[i];
  const oppCards: Card[] = new Array(oppHole);

  // Strength used for a sampled opponent's fold/call response. It is derived
  // only from cards visible at the decision point; sampled future board cards
  // never leak into the response policy. The final showdown score remains a
  // separate field for pot settlement.
  const decisionStrength = (cards: Card[]): number => {
    const preflop = vi.isOmaha
      ? omahaPreflopScore(cards, vi.isHiLo)
      : cards.length === 3
        ? pineapplePreflopScore(cards, vi.isShortDeck)
        : holdemPreflopScore(cards[0], cards[1], vi.isShortDeck);
    if (boardCards.length < 3) return preflop;
    if (vi.isOmaha) {
      const made = omahaQuickCategory(cards, boardCards) / 8;
      const draw = boardCards.length < 5 && omahaStrongDrawShape(cards, boardCards) ? 1 : 0;
      return clamp01(preflop * 0.2 + made * 0.7 + draw * 0.1);
    }
    const made = connectsBoard(cards, boardCards, vi.isShortDeck) / 10;
    return clamp01(preflop * 0.2 + made * 0.8);
  };

  // V7 adaptive checkpoints: evaluate the running estimate at 40%/65%/85% of
  // the budget and stop when it is >3.5 standard errors from every threshold
  // the postflop strategy actually compares against. TUNED (duplicate-deal
  // ablation): later checkpoints + stricter margin than the first cut — keeps
  // nearly all the latency win with no measurable equity-precision cost.
  const V7_THRESHOLDS = [0.18, 0.3, 0.42, 0.52, 0.62, 0.8];
  // V13: the floor used to be Math.max(60, ...), which for a trimmed Omaha
  // budget of 60 made checkpoint[0] EQUAL the whole budget — a no-op — and left
  // the other two out of order. The adaptive early exit was therefore dead for
  // every Omaha variant, while the iteration counts had been cut on the
  // assumption that it was live. Sorted, with a floor that can actually be
  // reached, the exit works again and pays for the larger samples above on the
  // decisions that are not close.
  const checkpoints = adaptive
    ? [
        Math.max(30, Math.floor(iterations * 0.4)),
        Math.floor(iterations * 0.65),
        Math.floor(iterations * 0.85),
      ].sort((a, b) => a - b)
    : null;
  let done = 0;
  // V40: the board shape the tiered Omaha sampler keys on, computed once.
  const omahaTierShape =
    vi.isOmaha &&
    boardCards.length >= 3 &&
    oppReads &&
    oppReads.some((r) => r && (r.aggrW > 0 || r.raised))
      ? omahaBoardShape(boardCards)
      : null;

  for (let iter = 0; iter < iterations; iter++) {
    // Partial Fisher-Yates: we only need the first `cardsNeeded` cards.
    for (let i = 0; i < cardsNeeded; i++) {
      const j = i + Math.floor(fastRandom() * (n - i));
      const tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }

    let dealIdx = 0;
    for (let i = boardCards.length; i < 5; i++) board[i] = deck[dealIdx++];

    // Hero high score
    let heroHi: number;
    if (vi.isOmaha) {
      populateBoardTripleCache(board);
      heroHi = scoreOmahaHiCachedBoard(holeCards, board);
    } else if (holeCards.length === 3) {
      // V35 pineapple: only two of the three ever play.
      heroHi = scoreBestTwoOfThree(holeCards, board, vi.isShortDeck);
    } else {
      // Hero cards + board evaluated as best-5-of-N
      const all = holeCards.concat(board);
      heroHi = scoreHoldem(all, all.length, vi.isShortDeck);
    }
    const heroLow = vi.isHiLo ? scoreOmahaLow(holeCards, board) : Infinity;

    let heroBestHi = true;
    let hiTies = 1;
    let bestLow = heroLow;
    let heroBestLow = heroLow !== Infinity;
    let lowTies = 1;
    let anyLow = heroLow !== Infinity;
    const opponentHigh: number[] = [];
    const opponentDecisionStrength: number[] = [];
    const opponentLow: Array<number | null> = [];
    const continuationStreets: TournamentContinuationStreet[] = [];
    if (
      outcomeOut?.captureContinuation &&
      !vi.isShortDeck &&
      !vi.isHiLo &&
      (vi.isOmaha ? holeCards.length >= 4 : holeCards.length === 2) &&
      boardCards.length >= 3 &&
      outcomeOut.samples.length <
        Math.min(outcomeOut.maxSamples, CONTINUATION_POLICY.maxOutcomeSamples)
    ) {
      const heroPreflop = vi.isOmaha
        ? omahaPreflopScore(holeCards, false)
        : holdemPreflopScore(holeCards[0], holeCards[1], false);
      for (let size = boardCards.length; size <= 5; size++) {
        const publicBoard = board.slice(0, size);
        const contactCat = vi.isOmaha
          ? Math.max(
              1,
              Math.min(9, Math.floor(scoreOmahaHiPartial(holeCards, publicBoard) / 0x100000))
            )
          : connectsBoard(holeCards, publicBoard, false);
        continuationStreets.push({
          street: size === 3 ? 'flop' : size === 4 ? 'turn' : 'river',
          heroStrength: continuationStrength(contactCat, heroPreflop),
          opponentStrength: [],
        });
      }
    }

    for (let o = 0; o < numOpponents; o++) {
      if (rangeUse) rangeUse.reachedMask |= 1 << o;
      const windowStart = dealIdx;
      for (let c = 0; c < oppHole; c++) oppCards[c] = deck[dealIdx++];

      // V3: range-conditioned sampling. If this opponent has a band, resample
      // their card window until the drawn hand's preflop strength falls inside
      // it. Tries scale with band width (narrow ranges need more attempts) and
      // the BEST draw seen is kept when nothing lands in-band, so tight reads
      // stay tight instead of degrading toward random.
      const band = oppBands ? oppBands[o] : null;
      if (band) {
        if (rangeUse) rangeUse.bandMask |= 1 << o;
        // AUDIT-FILES-B (2026-11-19): the band is PERCENTILE-intent (placeOmahaBandCombo
        // maps it through the reservoir CDF). The raw Omaha score is compressed (median
        // 0.24, p99 0.59), so measuring a percentile band against it, as this fallback
        // did, read a top-40% band [0.6, 1] as beyond p99 and kept the strongest of the
        // tries: the opponent drawn stronger than the read meant. Compare in the same unit.
        const scoreOf = (cards: Card[]): number =>
          vi.isOmaha
            ? omahaBandFallbackScore(cards, vi)
            : cards.length === 3
              ? pineapplePreflopScore(cards, vi.isShortDeck)
              : holdemPreflopScore(cards[0], cards[1], vi.isShortDeck);
        const distOf = (s: number): number =>
          s < band[0] ? band[0] - s : s > band[1] ? s - band[1] : 0;

        // V13: NLH-family two-card ranges are sampled EXACTLY from the
        // enumerated combo table — no rejection, no closest-miss fallback.
        // Measured bias of the old path on a [0.85,1.0] read: +17 equity
        // points in hero's favour. Omaha keeps rejection sampling because its
        // combo space cannot be enumerated.
        if (!vi.isOmaha && oppHole === 2) {
          if (placeBandCombo(deck, windowStart, n, band, vi.isShortDeck)) {
            oppCards[0] = deck[windowStart];
            oppCards[1] = deck[windowStart + 1];
          }
          // If the band has nothing left that avoids the dealt cards, the
          // uniform draw already in the window stands — the same fail-safe
          // the old code had, but now it is the rare case rather than the
          // majority one.
        } else if (
          vi.isOmaha &&
          placeOmahaBandCombo(deck, windowStart, n, band, oppHole, vi.isHiLo)
        ) {
          // V16: sampled exactly from the reservoir slice — no rejection, no
          // closest-miss fallback. Collisions with dealt cards fall through
          // to the legacy path below.
          for (let i = 0; i < oppHole; i++) oppCards[i] = deck[windowStart + i];
        } else {
          const narrow = band[1] - band[0] < 0.45;
          const tries = vi.isOmaha ? (narrow ? 6 : 4) : narrow ? 14 : 6;

          let bestDist = distOf(scoreOf(oppCards));
          let bestKeys: string[] | null = null; // null = current window is best
          if (bestDist > 0) {
            bestKeys = [];
            for (let i = 0; i < oppHole; i++) bestKeys.push(cardKey(oppCards[i]));
            for (let t = 0; t < tries && bestDist > 0; t++) {
              // Redraw the window uniformly from the remainder of the deck.
              for (let i = 0; i < oppHole; i++) {
                const slot = windowStart + i;
                const j = slot + Math.floor(fastRandom() * (n - slot));
                const tmp = deck[slot];
                deck[slot] = deck[j];
                deck[j] = tmp;
                oppCards[i] = deck[slot];
              }
              const d = distOf(scoreOf(oppCards));
              if (d < bestDist) {
                bestDist = d;
                if (d === 0) {
                  bestKeys = null; // current window is in-band — done
                } else {
                  bestKeys = [];
                  for (let i = 0; i < oppHole; i++) bestKeys.push(cardKey(oppCards[i]));
                }
              }
            }
            // Restore the best-seen draw into the window if the final redraw
            // was not it (cards were displaced into [windowStart, n) by swaps).
            if (bestKeys) {
              for (let i = 0; i < oppHole; i++) {
                const slot = windowStart + i;
                if (cardKey(deck[slot]) === bestKeys[i]) {
                  oppCards[i] = deck[slot];
                  continue;
                }
                for (let j = slot + 1; j < n; j++) {
                  if (cardKey(deck[j]) === bestKeys[i]) {
                    const tmp = deck[slot];
                    deck[slot] = deck[j];
                    deck[j] = tmp;
                    break;
                  }
                }
                oppCards[i] = deck[slot];
              }
            }
          }
        } // end Omaha rejection-sampling branch (V13)
      }

      // ═══ V12 BOARD-CONTACT CONDITIONING (NLH family, flop+) ═══
      // The preflop band says which hands an opponent STARTED with; it says
      // nothing about which of those hands bet this board. An aggressor's
      // sampled hands are pushed toward board CONTACT (pairs, draws) with a
      // probability scaled by how hard they have been betting; a passive
      // checked line gets its monsters down-sampled (capped stays capped).
      const read = oppReads ? oppReads[o] : null;
      // ═══ V15 OMAHA BOARD-CONTACT CONDITIONING (Dan 2026-08-26) ═══
      // The V12 conditioning below was NLH-only, so a PLO opponent RAISING on
      // a three-flush board was still sampled from his preflop band — mostly
      // hands with no flush — and a 9-high flush priced itself as a 75-85%
      // favourite against a range that in reality is full of bigger flushes.
      // This is the equity overstatement behind every "called off with the
      // small flush" hand. Omaha aggressors are now pushed toward hands that
      // CONTACT the board, using a cheap structural test (no scoring) and at
      // most two redraws so the MC budget is untouched. Tight bands skip it:
      // the Omaha band redraw cannot re-test the band (the V13 NLH collapse),
      // so conditioning there would trade one bias for another — the explicit
      // nut-discipline penalty in HorseLogic covers those pots instead.
      if (read && vi.isOmaha && boardCards.length >= 3 && (read.aggrW > 0 || read.raised)) {
        const bandWidth = band ? band[1] - band[0] : 1;
        // ═══ V40 TIERED OMAHA AGGRESSOR SAMPLING (Dan 2026-09-04) ═══
        // The V15 contact test above accepted almost every Omaha hand, so a
        // pot-pot-pot line was priced against the preflop band. The
        // aggressor's sampled hand must now reach a MADE CATEGORY that
        // scales with the line (see omahaTierRequirement), with a share of
        // the range left as bluffs and (before the river) strong draws
        // standing in for made hands. Tight bands (a 3-bet range) keep the
        // in-band sampler on every redraw so the V13 collapse cannot recur.
        const tier40 = read.streets != null ? omahaAggressorTier(read) : 0;
        if (rangeUse && read.streets != null) {
          rangeUse.tierMask |= 1 << o;
          rangeUse.tiers |= tier40 << (2 * o);
          // Mirror the actual short-circuit accesses inside omahaAggressorTier.
          // A pot-sized fraction can establish the tier without reading bigBet.
          if (tier40 > 0 && (read.lastFrac == null || !(read.lastFrac >= 0.7)))
            rangeUse.bigBetMask |= 1 << o;
        }
        if (tier40 >= 1 && omahaTierShape != null) {
          if (rangeUse) rangeUse.conditionedMask |= 1 << o;
          const baseReq = omahaTierRequirement(tier40, boardCards.length, omahaTierShape);
          const req =
            typeof read.pricedBetStrength === 'number' && Number.isFinite(read.pricedBetStrength)
              ? { ...baseReq, pStrong: read.pricedBetStrength }
              : baseReq;
          if (read.strictPressureRange === true && (!vi.isHiLo || read.highOnlyBoard === true)) {
            if (
              fastRandom() < req.pStrong &&
              placeOmahaPressureCombo(
                deck,
                windowStart,
                n,
                band,
                oppHole,
                boardCards,
                req.minCat,
                req.drawMinCat
              )
            ) {
              for (let i = 0; i < oppHole; i++) oppCards[i] = deck[windowStart + i];
            }
          } else {
            const tries = tier40 >= 3 ? 4 : 3;
            for (let t = 0; t < tries; t++) {
              const c40 = omahaQuickCategory(oppCards, boardCards);
              if (c40 >= req.minCat) break;
              if (c40 >= req.drawMinCat && omahaStrongDrawShape(oppCards, boardCards)) break;
              if (t === 0 && fastRandom() >= req.pStrong) break; // the bluff share
              const placed =
                band != null
                  ? placeOmahaBandCombo(deck, windowStart, n, band, oppHole, vi.isHiLo)
                  : false;
              if (!placed) {
                for (let i = 0; i < oppHole; i++) {
                  const slot = windowStart + i;
                  const j = slot + Math.floor(fastRandom() * (n - slot));
                  const tmp = deck[slot];
                  deck[slot] = deck[j];
                  deck[j] = tmp;
                }
              }
              for (let i = 0; i < oppHole; i++) oppCards[i] = deck[windowStart + i];
            }
          }
        } else if (bandWidth >= 0.45 && read.aggrW > 0) {
          if (rangeUse) rangeUse.conditionedMask |= 1 << o;
          const pConnect = Math.min(0.85, 0.4 + read.aggrW * 2.0);
          for (let t = 0; t < 2; t++) {
            if (omahaConnectsBoard(oppCards, boardCards)) break;
            if (fastRandom() >= pConnect) break; // some of the range IS air
            const placed =
              band != null
                ? placeOmahaBandCombo(deck, windowStart, n, band, oppHole, vi.isHiLo)
                : false;
            if (!placed) {
              for (let i = 0; i < oppHole; i++) {
                const slot = windowStart + i;
                const j = slot + Math.floor(fastRandom() * (n - slot));
                const tmp = deck[slot];
                deck[slot] = deck[j];
                deck[j] = tmp;
              }
            }
            for (let i = 0; i < oppHole; i++) oppCards[i] = deck[windowStart + i];
          }
        }
      }
      if (read && !vi.isOmaha && boardCards.length >= 3) {
        // V13: the redraw must STAY IN THE READ. It used to draw uniformly
        // from the whole remaining deck and never re-test the band, so any
        // in-band hand that failed to connect was replaced by an
        // unconditioned random one — the intersection "in band AND
        // connecting" was never sampled and the model collapsed to "anything
        // that connects". A 3-bettor's c-betting range acquired bottom two
        // pair and 72o, inflating villain equity and folding the horse's top
        // pair on a dry board. When a band is present the redraw now draws
        // from the band; without one it stays uniform, as before.
        const band13 = oppBands ? oppBands[o] : null;
        const redraw = () => {
          if (
            band13 &&
            oppHole === 2 &&
            placeBandCombo(deck, windowStart, n, band13, vi.isShortDeck)
          ) {
            oppCards[0] = deck[windowStart];
            oppCards[1] = deck[windowStart + 1];
            return;
          }
          for (let i = 0; i < oppHole; i++) {
            const slot = windowStart + i;
            const j = slot + Math.floor(fastRandom() * (n - slot));
            const tmp = deck[slot];
            deck[slot] = deck[j];
            deck[j] = tmp;
            oppCards[i] = deck[slot];
          }
        };
        if (read.aggrW > 0) {
          if (rangeUse) {
            rangeUse.conditionedMask |= 1 << o;
            rangeUse.bigBetMask |= 1 << o;
          }
          // V16: a BIG bet is sampled toward REAL strength (two pair+), not
          // just any contact — an overbettor's range is not middle pair.
          // SPEC-FL-01 (opt-in mark): a full fixed-limit river wager takes
          // the model's own ceiling (0.9 contact, four draws); a fixed-limit
          // raise is sampled toward two pair or better, as a big bet is.
          const full = read.fullBet === true;
          const wantCat = read.bigBet || (full && read.raised === true) ? 3 : 2;
          const pConnect = full
            ? 0.9
            : Math.min(0.9, (read.bigBet ? 0.55 : 0.4) + read.aggrW * 2.2);
          const tries = read.bigBet || full ? 4 : 3;
          for (let t = 0; t < tries; t++) {
            if (connectsBoard(oppCards, boardCards, vi.isShortDeck) >= wantCat) break;
            if (fastRandom() >= pConnect) break; // some of the range IS air
            redraw();
          }
        } else if (read.checked >= 1) {
          if (rangeUse) rangeUse.conditionedMask |= 1 << o;
          const cat = connectsBoard(oppCards, boardCards, vi.isShortDeck);
          if (cat >= 4 && fastRandom() < 0.55 + Math.min(0.25, read.checked * 0.12)) {
            redraw();
          }
        }
        // V62: a river bettor's hand is drawn from a target stratum - bluff
        // by the size class's bluff share, otherwise two pair+, top pair or
        // a weaker pair by the size class's value mix (V62_BLUFF_SHARE /
        // V62_VALUE_MIX) - placed exactly from the per-call band index. A
        // collision with cards already dealt keeps the contact-sampled hand.
        if (read.riverPolar === true && boardCards.length === 5 && oppHole === 2) {
          const index62 = v62Indexes ? v62Indexes[o] : null;
          if (index62) {
            const target62 = v62TargetClass(v62SizeClass(read), fastRandom(), fastRandom());
            if (placeV62Combo(deck, windowStart, n, index62, target62, vi.isShortDeck)) {
              oppCards[0] = deck[windowStart];
              oppCards[1] = deck[windowStart + 1];
            }
          }
        }
        // V66: a flop/turn raiser over the hero's own wager is drawn from the
        // raise stratum, placed exactly from the same per-call band index.
        if (read.raisePolar66 === true && raisePolar66Board && oppHole === 2) {
          const index66 = v62Indexes ? v62Indexes[o] : null;
          if (index66) {
            const street66 = boardCards.length === 4 ? 1 : 0;
            const target66 =
              read.raiseValueHeavy === true && street66 === 1
                ? styleValueRaiseTargetClass(0, fastRandom(), fastRandom())
                : v66RaiseTargetClass(street66, fastRandom(), fastRandom());
            if (placeV62Combo(deck, windowStart, n, index66, target66, vi.isShortDeck)) {
              oppCards[0] = deck[windowStart];
              oppCards[1] = deck[windowStart + 1];
            }
          }
        }
        // V67: a river raiser over the hero's own wager, the same placement
        // from the river raise stratum.
        if (read.raisePolar67 === true && boardCards.length === 5 && oppHole === 2) {
          const index67 = v62Indexes ? v62Indexes[o] : null;
          if (index67) {
            const target67 =
              read.raiseValueHeavy === true
                ? styleValueRaiseTargetClass(1, fastRandom(), fastRandom())
                : v67RiverRaiseTargetClass(fastRandom(), fastRandom());
            if (placeV62Combo(deck, windowStart, n, index67, target67, vi.isShortDeck)) {
              oppCards[0] = deck[windowStart];
              oppCards[1] = deck[windowStart + 1];
            }
          }
        }
      }

      let oppHi: number;
      if (vi.isOmaha) {
        oppHi = scoreOmahaHiCachedBoard(oppCards, board);
      } else if (oppHole === 3) {
        oppHi = scoreBestTwoOfThree(oppCards, board, vi.isShortDeck);
      } else {
        const all = oppCards.concat(board);
        oppHi = scoreHoldem(all, all.length, vi.isShortDeck);
      }
      if (oppHi > heroHi) heroBestHi = false;
      else if (oppHi === heroHi) hiTies++;
      if (outcomeOut) {
        opponentHigh.push(oppHi);
        opponentDecisionStrength.push(decisionStrength(oppCards));
        const oppPreflopCont =
          continuationStreets.length > 0
            ? vi.isOmaha
              ? omahaPreflopScore(oppCards, false)
              : holdemPreflopScore(oppCards[0], oppCards[1], false)
            : 0;
        for (const next of continuationStreets) {
          const size = next.street === 'flop' ? 3 : next.street === 'turn' ? 4 : 5;
          const pubBoard = board.slice(0, size);
          const oppCat = vi.isOmaha
            ? Math.max(
                1,
                Math.min(9, Math.floor(scoreOmahaHiPartial(oppCards, pubBoard) / 0x100000))
              )
            : connectsBoard(oppCards, pubBoard, false);
          next.opponentStrength.push(continuationStrength(oppCat, oppPreflopCont));
        }
      }

      if (vi.isHiLo) {
        const oppLow = scoreOmahaLow(oppCards, board);
        if (outcomeOut) opponentLow.push(oppLow === Infinity ? null : oppLow);
        if (oppLow !== Infinity) {
          anyLow = true;
          if (oppLow < bestLow) {
            bestLow = oppLow;
            heroBestLow = false;
            lowTies = 1;
          } else if (oppLow === bestLow && bestLow !== Infinity) {
            lowTies++;
          }
        }
      } else if (!heroBestHi && !outcomeOut) {
        // Non-hilo: once beaten we can stop early.
        break;
      } else if (outcomeOut) {
        opponentLow.push(null);
      }
    }

    if (outcomeOut && outcomeOut.samples.length < Math.max(0, Math.floor(outcomeOut.maxSamples))) {
      outcomeOut.samples.push({
        heroHigh: heroHi,
        opponentHigh,
        opponentDecisionStrength,
        heroLow: heroLow === Infinity ? null : heroLow,
        opponentLow,
        ...(continuationStreets.length > 0 ? { continuationStreets } : {}),
      });
    }

    const hiShare = heroBestHi ? 1 / hiTies : 0;
    if (!vi.isHiLo || !anyLow) {
      score += hiShare;
      if (splitOut) {
        splitOut.hi += hiShare;
        if (hiShare >= 0.999) splitOut.scoop++;
      }
    } else {
      const loShare = heroBestLow && bestLow !== Infinity ? 1 / lowTies : 0;
      const iterShare = hiShare * 0.5 + loShare * 0.5;
      score += iterShare;
      if (splitOut) {
        splitOut.hi += hiShare;
        splitOut.lo += loShare;
        if (iterShare >= 0.999) splitOut.scoop++;
        else if (iterShare > 0 && iterShare <= 0.26) splitOut.quarter++;
      }
    }
    done = iter + 1;

    if (
      checkpoints &&
      (done === checkpoints[0] || done === checkpoints[1] || done === checkpoints[2])
    ) {
      const eq = score / done;
      const se = Math.sqrt(Math.max(1e-6, eq * (1 - eq)) / done);
      let minDist = Infinity;
      for (const t of V7_THRESHOLDS) {
        const d = Math.abs(eq - t);
        if (d < minDist) minDist = d;
      }
      if (minDist > 3.5 * se) return finalizeSplit(splitOut, done, eq, rangeUse);
    }
  }

  return finalizeSplit(splitOut, done, score / done, rangeUse);
}

/** Normalize a HiLoSplit accumulator by the iterations actually run. */
function finalizeSplit(
  splitOut: HiLoSplit | undefined,
  done: number,
  eq: number,
  rangeUse?: HorseRangeSampleUse
): number {
  if (rangeUse) rangeUse.samples = done;
  if (splitOut && done > 0) {
    splitOut.hi /= done;
    splitOut.lo /= done;
    splitOut.scoop /= done;
    splitOut.quarter /= done;
  }
  return eq;
}

// Small bounded cache for preflop equities (variant|opps|canonical-combo).
const preflopEquityCache = new Map<string, number>();
/** horseEstimatesAreSeededPerNode: preflopEquity values seeded by their inputs alone, read inside a node frame. */
const preflopEquitySeededCache = new Map<string, number>();
let preflopCanonicalBudget = false;
/** Test seam: clear the seeded preflop equity cache. */
export function clearPreflopEquitySeededCache(): void {
  preflopEquitySeededCache.clear();
}
const PREFLOP_CACHE_MAX = 50_000;

function canonicalCombo(cards: Card[]): string {
  const sorted = [...cards].sort((a, b) => {
    const d = RANK_VALUES[b.rank] - RANK_VALUES[a.rank];
    return d !== 0 ? d : a.suit.localeCompare(b.suit);
  });
  const suitMap = new Map<string, string>();
  const labels = ['w', 'x', 'y', 'z'];
  let out = '';
  for (const c of sorted) {
    if (!suitMap.has(c.suit)) suitMap.set(c.suit, labels[suitMap.size]);
    out += c.rank + suitMap.get(c.suit)!;
  }
  return out;
}

export function preflopEquity(
  holeCards: Card[],
  numOpponents: number,
  vi: VariantInfo,
  variant: string
): number {
  const opps = Math.max(1, Math.min(numOpponents, 3));
  const key = `${variant}|${opps}|${canonicalCombo(holeCards)}`;
  // horseEstimatesAreSeededPerNode: inside a node frame the shared cache (filled by earlier decisions on the live
  // stream) is not read; a separate cache holds values seeded by the call's inputs alone (the same in every
  // process). Off: not entered.
  if (estimateFrameSeed !== 0 && estimateEntryDepth === 0 && !estimateCallerPinOpen) {
    estimateSeededCalls++;
    const hit = preflopEquitySeededCache.get(key);
    if (hit !== undefined) return hit;
    const saved = rngState;
    const prevCanonical = preflopCanonicalBudget;
    rngState =
      estimateSeedMix(
        estimateSeedMixString(ESTIMATE_SITE.PFEQ, key),
        ESTIMATE_SEED_SCHEME_VERSION
      ) || 1;
    estimateEntryDepth++;
    preflopCanonicalBudget = true;
    let seeded: number;
    try {
      seeded = simulateEquity(holeCards, [], opps, vi, vi.isOmaha ? 220 : 500);
    } finally {
      preflopCanonicalBudget = prevCanonical;
      estimateEntryDepth--;
      rngState = saved;
    }
    if (estimateTrace !== null)
      estimateTrace.push({
        site: ESTIMATE_SITE.PFEQ,
        key: estimateSeedMixString(0, key),
        value: seeded,
        seeded: true,
      });
    if (preflopEquitySeededCache.size >= PREFLOP_CACHE_MAX) preflopEquitySeededCache.clear();
    preflopEquitySeededCache.set(key, seeded);
    return seeded;
  }
  const cached = preflopEquityCache.get(key);
  if (cached !== undefined) return cached;
  // Higher iteration count preflop — it is cached, so the cost amortizes to ~0.
  const iters = vi.isOmaha ? 220 : 500;
  const eq = simulateEquity(holeCards, [], opps, vi, iters);
  if (preflopEquityCache.size >= PREFLOP_CACHE_MAX) preflopEquityCache.clear();
  preflopEquityCache.set(key, eq);
  return eq;
}

// ═══════════════════════════════════════════════════════════════════════════════
// PREFLOP HAND CLASSIFICATION (NLHE family) — tiered 169-combo strength 0..1
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Returns a percentile-style strength score (0..1) for a 2-card holdem hand.
 * Hand-tuned tiers — NOT equity vs random (which overrates small pairs and
 * underrates AK-type hands for raise/3-bet decisions).
 */
export function holdemPreflopScore(c1: Card, c2: Card, shortDeck: boolean): number {
  const r1 = RANK_VALUES[c1.rank];
  const r2 = RANK_VALUES[c2.rank];
  const hi = Math.max(r1, r2);
  const lo = Math.min(r1, r2);
  const suited = c1.suit === c2.suit;
  const pair = r1 === r2;
  const gap = hi - lo;

  let score: number;

  if (pair) {
    if (hi === 14)
      score = 1.0; // AA
    else if (hi === 13)
      score = 0.98; // KK
    else if (hi === 12)
      score = 0.95; // QQ
    else if (hi === 11)
      score = 0.9; // JJ
    else if (hi === 10)
      score = 0.86; // TT
    else if (hi === 9)
      score = 0.78; // 99
    else if (hi === 8)
      score = 0.72; // 88
    else if (hi === 7)
      score = 0.65; // 77
    else score = 0.45 + (hi - 2) * 0.03; // 22..66 -> 0.45..0.57
  } else if (hi === 14) {
    // Ace-high hands
    if (lo === 13)
      score = suited ? 0.96 : 0.93; // AK
    else if (lo === 12)
      score = suited ? 0.88 : 0.83; // AQ
    else if (lo === 11)
      score = suited ? 0.82 : 0.74; // AJ
    else if (lo === 10)
      score = suited ? 0.76 : 0.66; // AT
    else if (suited)
      // V28 AUDIT FIX: wheel-ace suits (A2s-A5s) were the lowest-scored
      // suited aces (0.520-0.544), which put every one of them BELOW the
      // 0.55 3-bet-bluff floor in HorsePreflop — the canonical ace-blocker
      // bluffs were unplayable as bluffs, while KTo/QJo (0.56-0.58) bluffed
      // instead. A5s>A4s>A3s>A2s for the straight, and all four sit above
      // A6s (the true bottom of the suited-ace ladder, no wheel, no
      // broadway). The ladder now says so.
      score =
        lo <= 5
          ? 0.556 + (lo - 2) * 0.006 // A2s 0.556 .. A5s 0.574
          : 0.535 + (lo - 6) * 0.01;
    // A6s 0.535 .. A9s 0.565
    else score = 0.34 + (lo - 2) * 0.01; // Axo
  } else if (hi === 13) {
    // King-high
    if (lo === 12)
      score = suited ? 0.79 : 0.7; // KQ
    else if (lo === 11)
      score = suited ? 0.73 : 0.62; // KJ
    else if (lo === 10)
      score = suited ? 0.68 : 0.56; // KT
    else score = suited ? 0.38 + (lo - 2) * 0.01 : 0.2 + (lo - 2) * 0.012;
  } else if (hi === 12) {
    if (lo === 11)
      score = suited ? 0.7 : 0.58; // QJ
    else if (lo === 10)
      score = suited ? 0.65 : 0.52; // QT
    else score = suited ? 0.34 + (lo - 2) * 0.01 : 0.16 + (lo - 2) * 0.011;
  } else if (hi === 11) {
    if (lo === 10)
      score = suited ? 0.64 : 0.5; // JT
    else if (lo === 9)
      // V28 AUDIT FIX: J9 was 0.55s/0.38o — scored ABOVE K9s (0.45) and
      // Q9s (0.41), both of which dominate it. Connectivity is worth
      // something; domination is worth more.
      score = suited ? 0.44 : 0.27; // J9
    else
      // V28: Jx low was 0.30+(lo-2)*0.01, which put J8s (0.36) BELOW T8s
      // (0.40) — a strictly dominated ordering. Lifted so Jx >= the same-gap
      // Tx hand.
      score = suited ? 0.33 + (lo - 2) * 0.012 : 0.13 + (lo - 2) * 0.011;
  } else {
    // Connectors / gappers / rags below jack-high
    const connected = gap === 1;
    const oneGap = gap === 2;
    if (connected && lo >= 4) {
      // 54s..T9s style hands
      score = suited ? 0.42 + (hi - 6) * 0.02 : 0.24 + (hi - 6) * 0.015;
    } else if (oneGap && lo >= 4) {
      score = suited ? 0.34 + (hi - 6) * 0.015 : 0.15 + (hi - 6) * 0.012;
    } else {
      // V28 AUDIT FIX: this bucket scored on high card ONLY, so 72s (0.224)
      // outranked 43s (0.188) and 72o outranked four hands that beat it.
      // Wide-gap rags now pay for their gap: 43s keeps its connectivity
      // credit above, and 72 sinks to the bottom where it belongs.
      const gapDrag = Math.max(0, gap - 2) * 0.014;
      score = suited
        ? Math.max(0.1, 0.14 + hi * 0.012 - gapDrag)
        : Math.max(0.02, 0.02 + hi * 0.01 - gapDrag);
    }
  }

  if (shortDeck) {
    // Short deck: suited/connected value rises, small pairs & offsuit rags
    // matter less, AK is effectively stronger (fewer dominated hands).
    if (suited) score += 0.03;
    if (!pair && gap <= 1) score += 0.03;
    if (pair && hi <= 9) score -= 0.04;
    if (hi === 14 && lo === 13) score += 0.02;
    // V28 AUDIT FIX: the A-6-7-8-9 wheel was not modelled at all. In short
    // deck the ace plays low in that straight, so A6-A9 are connectors —
    // the code computed gap = 14-lo and gave them nothing. A6s was scored
    // below A9s exactly as in the full deck, which is the wrong game.
    if (!pair && hi === 14 && lo >= 6 && lo <= 9) score += 0.035;
  }

  return clamp01(score);
}

/** Scratch for omahaPreflopScore (synchronous, never re-entered). */
const omahaScoreRanks = new Int32Array(16);
const omahaScoreRankCount = new Int32Array(15);
const omahaScoreSuitCount = new Int32Array(5);
const omahaScoreSuitAce = new Uint8Array(5);
function omahaScoreSuitIndex(suit: string): number {
  switch (suit) {
    case 'clubs':
      return 0;
    case 'diamonds':
      return 1;
    case 'hearts':
      return 2;
    case 'spades':
      return 3;
    default:
      return 4;
  }
}

/**
 * Omaha starting-hand quality 0..1 — Hutchison-style: high pairs, double-suited
 * to big cards, connected rundowns, penalize danglers. Works for 4/5/6 cards.
 */
export function omahaPreflopScore(cards: Card[], isHiLo: boolean): number {
  // THE SAME SCORE WITHOUT ALLOCATION (2026-11-26, PLO-OWNER lead-7; it runs once per drawn hand in the range
  // samplers, tens of thousands of times in one priced decision): counts in fixed scratch arrays in place of maps,
  // sets and sorted copies. Every addition to `pts` is made in the same order as before (the pair and suit points
  // are whole numbers; then the rundown gaps from the top rank down; then the high cards from the top down), so the
  // floating-point result is bit-identical (law: anOopReraiseRangeEquityIsUnchanged.law.test.ts).
  const n = cards.length;
  omahaScoreReset();
  for (let i = 0; i < n; i++) {
    const c = cards[i];
    omahaScoreAdd(i, RANK_VALUES[c.rank], omahaScoreSuitIndex(c.suit));
  }
  const score = omahaPreflopScoreOfScratch(n, isHiLo);
  omahaScoreReset(); // the scratch is all zero between calls (omahaPreflopScoreOfIds relies on it)
  return score;
}

/**
 * omahaPreflopScore of the hand whose card ids (rank value x 4 + suit index, OMAHA_CARD_ID) are
 * ids[start .. start + n - 1]: the same score, bit for bit, without Card objects (the range samplers' hot loop).
 */
export function omahaPreflopScoreOfIds(
  ids: ArrayLike<number>,
  start: number,
  n: number,
  isHiLo: boolean
): number {
  if (!isHiLo) return omahaHighPreflopScoreOfIds(ids, start, n);
  for (let i = 0; i < n; i++) {
    const id = ids[start + i];
    omahaScoreAdd(i, id >> 2, id & 3);
  }
  const score = omahaPreflopScoreOfScratch(n, isHiLo);
  // clear only what this hand set (the scratch is all zero between calls)
  for (let i = 0; i < n; i++) {
    const id = ids[start + i];
    omahaScoreRankCount[id >> 2] = 0;
    omahaScoreSuitCount[id & 3] = 0;
    omahaScoreSuitAce[id & 3] = 0;
  }
  return score;
}

/**
 * omahaPreflopScore(cards, false) from card ids with rank bit masks and suit counters in locals: the same additions
 * to the same total in the same order (pair and suit points: whole numbers; then the rundown gaps from the top rank
 * down; then the high cards from the top rank down, once per card), so the same value bit for bit.
 */
function omahaHighPreflopScoreOfIds(ids: ArrayLike<number>, start: number, n: number): number {
  let once = 0;
  let twice = 0;
  let thrice = 0;
  let four = 0;
  let suitCounts = 0; // four bits per suit
  let aceSuits = 0;
  for (let i = 0; i < n; i++) {
    const id = ids[start + i];
    const bit = 1 << (id >> 2);
    four |= thrice & bit;
    thrice |= twice & bit;
    twice |= once & bit;
    once |= bit;
    const si = id & 3;
    suitCounts += 1 << (si << 2);
    if (id >> 2 === 14) aceSuits |= 1 << si;
  }
  let pts = 0;
  // pairs: exactly two of a rank
  let pairs = twice & ~thrice;
  while (pairs) {
    const r = 31 - Math.clz32(pairs);
    pairs ^= 1 << r;
    if (r === 14) pts += 8;
    else if (r >= 12) pts += 6;
    else if (r >= 10) pts += 4;
    else pts += 2;
  }
  // three or more of a rank
  let trips = thrice;
  while (trips) {
    trips &= trips - 1;
    pts -= 2;
  }
  let suitedGroups = 0;
  for (let si = 0; si < 4; si++) {
    const count = (suitCounts >> (si << 2)) & 15;
    if (count >= 2) {
      suitedGroups++;
      pts += aceSuits & (1 << si) ? 4 : 2;
      if (count >= 4) pts -= 2;
    }
  }
  if (suitedGroups >= 2) pts += 2;
  // rundown gaps between the distinct ranks, from the top down
  let rest = once;
  let prev = 0;
  while (rest) {
    const r = 31 - Math.clz32(rest);
    rest ^= 1 << r;
    if (prev !== 0) {
      const g = prev - r;
      if (g === 1) pts += 2.5;
      else if (g === 2) pts += 1.2;
      else if (g === 3) pts += 0.5;
    }
    prev = r;
  }
  // high cards, from the top down, once per card
  for (let r = 14; r >= 10; r--) {
    const bit = 1 << r;
    if (!(once & bit)) continue;
    const copies = four & bit ? 4 : thrice & bit ? 3 : twice & bit ? 2 : 1;
    const add = r === 14 ? 1.5 : r >= 12 ? 1 : 0.5;
    for (let k = 0; k < copies; k++) pts += add;
  }
  const holeShift = n >= 6 ? 8.8 : n === 5 ? 4.7 : 0;
  return clamp01((pts - holeShift) / 30);
}

function omahaScoreReset(): void {
  omahaScoreRankCount.fill(0);
  omahaScoreSuitCount.fill(0);
  omahaScoreSuitAce.fill(0);
}
/** Card i of the hand: rank value r (2..14), suit index si; the ranks are kept sorted highest first. */
function omahaScoreAdd(i: number, r: number, si: number): void {
  const ranks = omahaScoreRanks;
  // insertion sort, highest first (n <= 6)
  let k = i;
  while (k > 0 && ranks[k - 1] < r) {
    ranks[k] = ranks[k - 1];
    k--;
  }
  ranks[k] = r;
  omahaScoreRankCount[r]++;
  omahaScoreSuitCount[si]++;
  if (r === 14) omahaScoreSuitAce[si] = 1;
}

function omahaPreflopScoreOfScratch(n: number, isHiLo: boolean): number {
  const ranks = omahaScoreRanks;
  const rankCount = omahaScoreRankCount;
  const suitCount = omahaScoreSuitCount;
  const suitAce = omahaScoreSuitAce;
  let pts = 0;

  // Pair points (whole numbers: the order of addition does not change the sum)
  for (let r = 2; r <= 14; r++) {
    const count = rankCount[r];
    if (count === 2) {
      if (r === 14) pts += 8;
      else if (r >= 12) pts += 6;
      else if (r >= 10) pts += 4;
      else pts += 2;
    } else if (count >= 3) {
      pts -= 2; // trips in hand are dead cards in Omaha
    }
  }

  // Suit points — suited to the ace is the big one; double-suited best (whole numbers)
  let suitedGroups = 0;
  for (let si = 0; si < 5; si++) {
    const count = suitCount[si];
    if (count >= 2) {
      suitedGroups++;
      pts += suitAce[si] ? 4 : 2;
      if (count >= 4) pts -= 2; // 4 of one suit blocks own outs
    }
  }
  if (suitedGroups >= 2) pts += 2; // double-suited bonus

  // Connectivity — count distinct ranks forming tight rundowns (from the top rank down, as before)
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const r = ranks[i];
    if (r === prev) continue;
    if (prev !== 0) {
      const g = prev - r;
      if (g === 1) pts += 2.5;
      else if (g === 2) pts += 1.2;
      else if (g === 3) pts += 0.5;
    }
    prev = r;
  }
  // High-card quality (from the top down, as before)
  for (let i = 0; i < n; i++) {
    const r = ranks[i];
    if (r === 14) pts += 1.5;
    else if (r >= 12) pts += 1;
    else if (r >= 10) pts += 0.5;
  }

  if (isHiLo) {
    // Low potential: A2 / A3 / 23 combos gain a lot of value in plo8
    const hasA = rankCount[14] > 0;
    const has2 = rankCount[2] > 0;
    const has3 = rankCount[3] > 0;
    if (hasA && has2)
      pts += has3 ? 7.5 : 6; // A23 carries counterfeit backup
    else if (hasA && has3) pts += 4;
    else if (has2 && has3) pts += 2;
    let lowCount = 0;
    for (let i = 0; i < n; i++) if (ranks[i] <= 8 || ranks[i] === 14) lowCount++;
    if (lowCount >= 3) pts += 1.5;
  }

  // Normalize: premium AAKK-ds style hands land around 28-32 points.
  //
  // V15 (Dan 2026-08-26): the raw point sum grows with every extra hole card
  // (more pairs, more suits, more connections exist in 5 and 6 cards), and a
  // single /30 divisor let that growth masquerade as hand strength. Measured
  // over 200k random hands per variant: the MEDIAN plo6 hand scored 0.53 and
  // the median plo5 hand 0.40 against plo4's 0.24 — above the facing-a-raise
  // call threshold (0.52) on a completely average holding, which is why the
  // plo5/plo6 fleets played far too many hands far too hard. Subtracting the
  // measured median shift aligns the distributions almost exactly (p85 within
  // 0.2 points, p95 within 1.4 points of plo4's curve), so a percentile
  // threshold now selects the same QUALITY of hand in every Omaha variant.
  const holeShift = n >= 6 ? 8.8 : n === 5 ? 4.7 : 0;
  return clamp01((pts - holeShift) / 30);
}

/** Pineapple (3-card) preflop: best 2-card combo + backup potential. */
export function pineapplePreflopScore(cards: Card[], shortDeck: boolean): number {
  let best = 0;
  let second = 0;
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const s = holdemPreflopScore(cards[i], cards[j], shortDeck);
      if (s > best) {
        second = best;
        best = s;
      } else if (s > second) {
        second = s;
      }
    }
  }
  return clamp01(best + second * 0.12);
}

export interface RangeAdvantageEstimate {
  madeRangeChange?: OmahaMadeRangeEstimate;
  equity: number;
  standardError: number;
  samples: number;
  advantage: boolean;
  disadvantage: boolean;
}
const rangeAdvantageCache = new Map<string, RangeAdvantageEstimate>();
/** Public range versus public range on this board. Hero's actual holding and
 * every opponent's private cards are deliberately absent. The same physical
 * deck supplies both ranges and the runout; exact Omaha 2+3 / split-low rules
 * use the same evaluators as hand equity. A local deterministic stream is
 * saved/restored, so a cache hit and a cold second look consume no decision RNG.
 * This bounded approximation is not a solver range or a guaranteed nut edge. */
export function estimateRangeAdvantage(
  board: Card[],
  heroBand: [number, number],
  oppBand: [number, number],
  vi: VariantInfo,
  options?: { previousBoard?: Card[] }
): RangeAdvantageEstimate | null {
  if (
    board.length < 3 ||
    board.length > 5 ||
    new Set(board.map(cardKey)).size !== board.length ||
    board.some((c) => !FULL_DECK.some((d) => cardKey(c) === cardKey(d))) ||
    (!vi.isOmaha && vi.holeCount !== 2) ||
    vi.isFixedLimit ||
    vi.isShortDeck
  )
    return null;
  if (
    [heroBand, oppBand].some(
      (b) => !b.every(Number.isFinite) || b[0] < 0 || b[1] > 1 || b[0] >= b[1]
    )
  )
    return null;
  const previous = options?.previousBoard;
  const highOnly =
    !vi.isHiLo ||
    new Set(board.map((c) => (c.rank === 'A' ? 1 : RANK_VALUES[c.rank])).filter((r) => r <= 8))
      .size < 3;
  const paired =
    vi.isOmaha &&
    highOnly &&
    previous != null &&
    board.length >= 4 &&
    previous.length === board.length - 1 &&
    previous.every((c, i) => cardKey(c) === cardKey(board[i]));
  const physicalNut = paired ? publicPhysicalNutHigh(board) : 0;
  let previousSum = 0,
    currentMadeSum = 0,
    deltaSum = 0,
    delta2 = 0,
    hn = 0,
    on = 0,
    nd2 = 0;
  const key = JSON.stringify([
    ...(paired ? [board.map(cardKey)] : []),
    vi.holeCount,
    vi.isHiLo,
    board.map(cardKey).sort(),
    heroBand,
    oppBand,
  ]);
  const copy = (value: RangeAdvantageEstimate): RangeAdvantageEstimate => ({
    ...value,
    ...(value.madeRangeChange ? { madeRangeChange: { ...value.madeRangeChange } } : {}),
  });
  const cached = rangeAdvantageCache.get(key);
  if (cached) return copy(cached);
  const saved = saveFastRandom();
  let seed = 2166136261;
  for (let i = 0; i < key.length; i++) seed = Math.imul(seed ^ key.charCodeAt(i), 16777619);
  const known = new Set(board.map(cardKey));
  const available = FULL_DECK.filter((c) => !known.has(cardKey(c)));
  const h = vi.holeCount,
    n = available.length;
  let total = 0,
    sum = 0,
    sum2 = 0;
  seedFastRandom(seed);
  try {
    for (let sample = 0; sample < 128; sample++) {
      const deck = available.slice();
      const place = (start: number, band: [number, number]) =>
        vi.isOmaha
          ? placeOmahaBandCombo(deck, start, n, band, h, vi.isHiLo)
          : placeBandCombo(deck, start, n, band, false);
      if (!place(0, heroBand) || !place(h, oppBand)) continue;
      for (let j = 2 * h; j < 2 * h + 5 - board.length; j++) {
        const k = j + Math.floor(fastRandom() * (n - j));
        [deck[j], deck[k]] = [deck[k], deck[j]];
      }
      const hero = deck.slice(0, h),
        opp = deck.slice(h, 2 * h),
        runout = [...board, ...deck.slice(2 * h, 2 * h + 5 - board.length)];
      const high = (hole: Card[]) =>
        vi.isOmaha ? scoreOmahaHi(hole, runout) : scoreHoldem([...hole, ...runout], 7, false);
      const hs = high(hero),
        os = high(opp);
      if (paired && previous) {
        const hp = scoreOmahaHiPartial(hero, previous),
          op = scoreOmahaHiPartial(opp, previous);
        const hc = scoreOmahaHiPartial(hero, board),
          oc = scoreOmahaHiPartial(opp, board);
        const ps = hp > op ? 1 : hp === op ? 0.5 : 0,
          cs = hc > oc ? 1 : hc === oc ? 0.5 : 0,
          d = cs - ps;
        const heroN = hc === physicalNut ? 1 : 0,
          oppN = oc === physicalNut ? 1 : 0,
          nd = heroN - oppN;
        previousSum += ps;
        currentMadeSum += cs;
        deltaSum += d;
        delta2 += d * d;
        hn += heroN;
        on += oppN;
        nd2 += nd * nd;
      }
      let share = hs > os ? 1 : hs === os ? 0.5 : 0;
      if (vi.isHiLo) {
        const hl = scoreOmahaLow(hero, runout),
          ol = scoreOmahaLow(opp, runout);
        if (Number.isFinite(hl) || Number.isFinite(ol)) {
          const low =
            Number.isFinite(hl) && hl < ol ? 1 : Number.isFinite(hl) && hl === ol ? 0.5 : 0;
          share = (share + low) / 2;
        }
      }
      total++;
      sum += share;
      sum2 += share * share;
    }
  } finally {
    restoreFastRandom(saved);
  }
  if (total < 96) return null;
  const equity = sum / total,
    se = Math.sqrt(Math.max(0, sum2 / total - equity * equity) / total);
  const read = {
    equity,
    standardError: se,
    samples: total,
    advantage: equity - 1.96 * se > 0.5,
    disadvantage: equity + 1.96 * se < 0.5,
  };
  if (paired) {
    const d = deltaSum / total,
      nd = (hn - on) / total;
    const variance = Math.max(0, delta2 / total - d * d),
      nv = Math.max(0, nd2 / total - nd * nd);
    const log = Math.log(3 / 0.05),
      nr = Math.sqrt((2 * nv * log) / total) + (6 * log) / total;
    (read as RangeAdvantageEstimate).madeRangeChange = {
      samples: total,
      previousShare: previousSum / total,
      currentShare: currentMadeSum / total,
      madeShareDelta: d,
      deltaStandardError: Math.sqrt(variance / total),
      improves: d > 1.96 * Math.sqrt(variance / total),
      worsens: d < -1.96 * Math.sqrt(variance / total),
      heroNutMass: hn / total,
      opponentNutMass: on / total,
      nutMassDelta: nd,
      nutDeltaStandardError: Math.sqrt(nv / total),
      nutAdvantage: nd > nr,
      nutDisadvantage: nd < -nr,
    };
  }
  rangeAdvantageCache.set(key, read);
  while (rangeAdvantageCache.size > 512)
    rangeAdvantageCache.delete(rangeAdvantageCache.keys().next().value!);
  return copy(read);
}

/** Heads-up public-range MADE strength, not terminal equity. The same
 * physical hole combinations are scored before/after the last public card.
 * A qualifying low or multiway pot leaves this high-only signal unavailable. */
export interface OmahaMadeRangeEstimate {
  samples: number;
  previousShare: number;
  currentShare: number;
  madeShareDelta: number;
  deltaStandardError: number;
  improves: boolean;
  worsens: boolean;
  heroNutMass: number;
  opponentNutMass: number;
  nutMassDelta: number;
  nutDeltaStandardError: number;
  nutAdvantage: boolean;
  nutDisadvantage: boolean;
}
const omahaPhysicalNutCache = new Map<string, number>();
function publicPhysicalNutHigh(board: Card[]): number {
  const key = board.map(cardKey).sort().join('|');
  const hit = omahaPhysicalNutCache.get(key);
  if (hit !== undefined) return hit;
  const used = new Set(board.map(cardKey));
  const remaining = FULL_DECK.filter((card) => !used.has(cardKey(card)));
  let best = 0;
  const scratch: Card[] = new Array(5);
  for (let a = 0; a < remaining.length; a++)
    for (let b = a + 1; b < remaining.length; b++) {
      scratch[0] = remaining[a];
      scratch[1] = remaining[b];
      for (let x = 0; x < board.length; x++)
        for (let y = x + 1; y < board.length; y++)
          for (let z = y + 1; z < board.length; z++) {
            scratch[2] = board[x];
            scratch[3] = board[y];
            scratch[4] = board[z];
            best = Math.max(best, scoreFiveCards(scratch));
          }
    }
  omahaPhysicalNutCache.set(key, best);
  if (omahaPhysicalNutCache.size > 128)
    omahaPhysicalNutCache.delete(omahaPhysicalNutCache.keys().next().value!);
  return best;
}

// ─────────────────────────────────────────────────────────────────────────
// PLO6 RIVER: HOW MANY HOLDINGS BEAT THIS HAND (2026-10-25)
// ─────────────────────────────────────────────────────────────────────────
/** Best Omaha score: exactly two hole cards and three board cards. */
function omahaBestScore(hole: Card[], board: Card[]): number {
  let best = -1;
  for (let a = 0; a < hole.length; a++)
    for (let b = a + 1; b < hole.length; b++)
      for (let x = 0; x < board.length; x++)
        for (let y = x + 1; y < board.length; y++)
          for (let z = y + 1; z < board.length; z++) {
            const s = scoreFiveCards([hole[a], hole[b], board[x], board[y], board[z]]);
            if (s > best) best = s;
          }
  return best;
}

/**
 * On a complete five-card board, the number of two-card holdings from the
 * unseen cards that make a strictly better Omaha hand than `hole`, counted up
 * to `cap` (the answer is min(true count, cap)). 0 is the effective nuts. A
 * tie is not a beater. Null when the board is not complete or cards overlap.
 */
export function omahaRiverBeatingCombos(hole: Card[], board: Card[], cap = 64): number | null {
  if (!Array.isArray(hole) || !Array.isArray(board) || board.length !== 5 || hole.length < 2)
    return null;
  const key = (c: Card) => `${c.rank}${c.suit}`;
  const seen = new Set([...hole, ...board].map(key));
  if (seen.size !== hole.length + board.length) return null;
  const mine = omahaBestScore(hole, board);
  const unseen: Card[] = [];
  for (const rank of RANKS)
    for (const suit of SUITS) {
      const c = { rank, suit } as Card;
      if (!seen.has(key(c))) unseen.push(c);
    }
  let beaters = 0;
  for (let i = 0; i < unseen.length; i++)
    for (let j = i + 1; j < unseen.length; j++)
      if (omahaBestScore([unseen[i], unseen[j]], board) > mine && ++beaters >= cap) return cap;
  return beaters;
}

/** Deterministic samples behind omahaRiverBeatProbability. */
export const OMAHA_BEAT_PROBABILITY_SAMPLES = 20_000;

/**
 * On a complete board, the probability that ONE random opponent holding
 * `handSize` unseen cards can make a strictly better Omaha hand than `hole`.
 * Counting beating two-card holdings overstates a single-card threat: on
 * 2-2-2 every holding with the last deuce is quads, 40 holdings that all
 * share one card, which a six-card hand holds about 15% of the time. The
 * sample is deterministic (seeded by the cards, never the shared horse RNG),
 * so a replay of the same spot always answers the same. Null when the board
 * is incomplete or cards overlap.
 */
export function omahaRiverBeatProbability(
  hole: Card[],
  board: Card[],
  handSize = hole.length,
  samples = OMAHA_BEAT_PROBABILITY_SAMPLES
): number | null {
  if (!Array.isArray(hole) || !Array.isArray(board) || board.length !== 5 || hole.length < 2)
    return null;
  const key = (c: Card) => `${c.rank}${c.suit}`;
  const seen = new Set([...hole, ...board].map(key));
  if (seen.size !== hole.length + board.length) return null;
  const mine = omahaBestScore(hole, board);
  const unseen: Card[] = [];
  for (const rank of RANKS)
    for (const suit of SUITS) {
      const c = { rank, suit } as Card;
      if (!seen.has(key(c))) unseen.push(c);
    }
  const n = unseen.length;
  const beats = new Uint8Array(n * n);
  let any = false;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      if (omahaBestScore([unseen[i], unseen[j]], board) > mine) {
        beats[i * n + j] = 1;
        beats[j * n + i] = 1;
        any = true;
      }
  if (!any) return 0;
  const size = Math.max(2, Math.min(handSize, n));
  // FNV-1a over the spot, then xorshift32: a private, reproducible stream.
  let seed = 0x811c9dc5;
  for (const ch of [...hole.map(key).sort(), '|', ...board.map(key)].join(''))
    seed = Math.imul(seed ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  if (seed === 0) seed = 1;
  const next = (): number => {
    seed ^= seed << 13;
    seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    seed >>>= 0;
    return seed / 4294967296;
  };
  const pool = Array.from({ length: n }, (_, i) => i);
  let hits = 0;
  for (let t = 0; t < samples; t++) {
    for (let k = 0; k < size; k++) {
      const r = k + Math.floor(next() * (n - k));
      const tmp = pool[k];
      pool[k] = pool[r];
      pool[r] = tmp;
    }
    let hit = false;
    for (let a = 0; a < size && !hit; a++)
      for (let b = a + 1; b < size; b++)
        if (beats[pool[a] * n + pool[b]]) {
          hit = true;
          break;
        }
    if (hit) hits++;
  }
  return hits / samples;
}

/**
 * V54 RIVER BLUFF (2026-10-24): what hero's PUBLIC river range is made of
 * against the opponent's public range on this exact board. Each sampled
 * hero combo is scored against `OPP_PER_HERO` sampled opponent combos; a combo
 * winning at least `valueBar` of them is value, one winning at most `airBar`
 * is air. The ratio of value to air is what caps how often a river bluff may
 * fire at a given size (HorseLogic V54). Hero's actual holding and every
 * private card are deliberately absent.
 *
 * River only (no runout), high-only games only (Hold'em and PLO4/5/6). A
 * private deterministic stream keyed by the inputs is saved and restored
 * around the sampling, so the estimate is reproducible and consumes no
 * decision RNG. Returns null when the bands cannot be sampled. A bounded
 * approximation, not a solver range.
 */
export interface RiverRangeComposition {
  valueShare: number;
  airShare: number;
  samples: number;
}
const riverCompositionCache = new Map<string, RiverRangeComposition>();
export function estimateRiverRangeComposition(
  board: Card[],
  heroBand: [number, number],
  oppBand: [number, number],
  vi: VariantInfo,
  valueBar = 0.65,
  airBar = 0.2
): RiverRangeComposition | null {
  if (
    !Number.isFinite(valueBar) ||
    !Number.isFinite(airBar) ||
    airBar < 0 ||
    valueBar > 1 ||
    airBar >= valueBar ||
    (vi.isOmaha && ![4, 5, 6].includes(vi.holeCount)) ||
    board.length !== 5 ||
    new Set(board.map(cardKey)).size !== 5 ||
    board.some((c) => !FULL_DECK.some((d) => cardKey(c) === cardKey(d))) ||
    (!vi.isOmaha && vi.holeCount !== 2) ||
    vi.isHiLo ||
    vi.isFixedLimit ||
    vi.isShortDeck
  )
    return null;
  if (
    [heroBand, oppBand].some(
      (b) => !b.every(Number.isFinite) || b[0] < 0 || b[1] > 1 || b[0] >= b[1]
    )
  )
    return null;
  const key = JSON.stringify([
    vi.holeCount,
    board.map(cardKey).sort(),
    heroBand,
    oppBand,
    valueBar,
    airBar,
  ]);
  const cached = riverCompositionCache.get(key);
  if (cached) return { ...cached };
  const HERO_SAMPLES = 96;
  const OPP_PER_HERO = 8;
  const known = new Set(board.map(cardKey));
  const available = FULL_DECK.filter((c) => !known.has(cardKey(c)));
  const h = vi.holeCount;
  const n = available.length;
  const score = (hole: Card[]) =>
    vi.isOmaha ? scoreOmahaHi(hole, board) : scoreHoldem([...hole, ...board], 7, false);
  const place = (deck: Card[], start: number, band: [number, number]) =>
    vi.isOmaha
      ? placeOmahaBandCombo(deck, start, n, band, h, false)
      : placeBandCombo(deck, start, n, band, false);
  let seed = 2166136261;
  for (let i = 0; i < key.length; i++) seed = Math.imul(seed ^ key.charCodeAt(i), 16777619);
  const saved = saveFastRandom();
  let total = 0;
  let value = 0;
  let air = 0;
  seedFastRandom(seed ^ 0x54);
  try {
    for (let sample = 0; sample < HERO_SAMPLES; sample++) {
      const deck = available.slice();
      if (!place(deck, 0, heroBand)) continue;
      const heroScore = score(deck.slice(0, h));
      let faced = 0;
      let won = 0;
      for (let j = 0; j < OPP_PER_HERO; j++) {
        if (!place(deck, h, oppBand)) continue;
        const os = score(deck.slice(h, 2 * h));
        faced++;
        won += heroScore > os ? 1 : heroScore === os ? 0.5 : 0;
      }
      if (faced < OPP_PER_HERO / 2) continue;
      const share = won / faced;
      total++;
      if (share >= valueBar) value++;
      else if (share <= airBar) air++;
    }
  } finally {
    restoreFastRandom(saved);
  }
  if (total < HERO_SAMPLES / 2) return null;
  const read = { valueShare: value / total, airShare: air / total, samples: total };
  riverCompositionCache.set(key, read);
  while (riverCompositionCache.size > 512)
    riverCompositionCache.delete(riverCompositionCache.keys().next().value!);
  return { ...read };
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * CORRELATED MULTI-BOARD BOMB-POT EQUITY EVALUATOR (Wave 2 Enhancement #3)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Evaluates 2-board or 3-board pots (`communityCards`, `communityCards2`,
 * `communityCards3`) on the **SAME** sampled opponent hand(s) and **SAME**
 * single shared-deck deal per Monte Carlo iteration, instead of running `N`
 * uncorrelated `simulateEquity` passes that miss joint scoop/quarter variance
 * and shared card removal across boards.
 */
export interface CorrelatedMultiBoardEquity {
  /** Overall pot-share equity across all boards (`0..1`). */
  meanEquity: number;
  /** Individual board equities (`length === boards.length`). */
  boardEquities: number[];
  /** Probability hero wins >= 85% of the total pot (scooping 2/2 or 3/3 boards). */
  pScoop: number;
  /** Probability hero wins >= 48% of the total pot (at least splitting a 2-board pot or 1.5/3). */
  pHalfOrBetter: number;
  /** Probability hero wins > 0% but <= 28% (2-board) or <= 35% (3-board: 1/3 share or worse). */
  pQuarteredOrWorse: number;
  /** Probability hero is completely scooped (`0%` pot share). */
  pZero: number;
  /** Executed iteration count. */
  samples: number;
  /**
   * Only with `extra.prefix`: pot-share equity against the first m opponents (index m = 0..numOpponents; index 0 is 1)
   * from the same deals, so one read prices every number of further callers.
   */
  prefixEquity?: number[];
  /** Only with `extra.prefix` and a tight gate: the same, over the deals whose gated opponent also passed it. */
  tightPrefixEquity?: number[];
  /** Deals counted in `tightPrefixEquity`. */
  tightSamples?: number;
  /** Distinct gated-opponent hands those deals were drawn from. */
  tightHands?: number;
  /** Only with a `cont` gate: the same over the deals whose gated hand continues facing a raise, its deals and hands,
   *  and over the continuing deals that are not in `tight` (he calls the raise). */
  contPrefixEquity?: number[];
  contSamples?: number;
  contHands?: number;
  callPrefixEquity?: number[];
  callSamples?: number;
  /** Whether a gate was applied (its pool held enough hands). */
  gated?: boolean;
}

/**
 * A strength gate on one sampled opponent (omahaBombPotFacingBetIsPriced, PLO-OWNER lead-14 BOMBPOT2): the
 * opponent holds a hand only from the top `fraction` of what he could hold (his band), ranked on the CURRENT boards
 * by the sum over boards of omahaQuickCategory plus one half for omahaStrongDrawShape before the river. `tight`
 * marks the deals whose hand is also in his top `tight` fraction (counted separately).
 */
export interface MultiBoardOppGate {
  fraction: number;
  tight?: number;
  /** v3 (BOMBPOT3): a WEIGHTED range. The hands below his top `fraction` join the pool at this weight relative to
   *  the top (0..1), thinned deterministically over the drawn order (no draw of its own). Absent: the hard cut. */
  below?: number;
  /** v3 (BOMBPOT3): the top `cont` share of the POOL (by the same score) continues facing a raise; the deals whose
   *  gated hand is in it are counted separately (contPrefixEquity), and those of them not in `tight` (callPrefixEquity). */
  cont?: number;
}

/** Optional extras of the correlated multi-board read; absent, the read is exactly as before. */
export interface CorrelatedMultiBoardExtra {
  prefix?: boolean;
  /** the first gate in opponent order applies (one gated opponent per read) */
  gates?: ReadonlyArray<MultiBoardOppGate | null>;
  /** a band covering the whole range is no band: the deal is already uniform (no reservoir placement); a read's
   *  redraw is then a uniform redraw */
  fullBandIsRandom?: boolean;
  /** after `after` deals, stop when `clear` says the answer can no longer move (a sequential read) */
  stopEarly?: {
    after: number;
    clear: (
      prefix: number[],
      samples: number,
      tightPrefix: number[],
      tightSamples: number,
      tightHands: number
    ) => boolean;
  };
  /** told the size of the gated opponent's pool when one is applied */
  onPool?: (size: number) => void;
  /** v3 (BOMBPOT3): told the running continuing read (a `cont` gate) just before each stopEarly test */
  onCont?: (c: {
    cont: number[];
    contN: number;
    contHands: number;
    call: number[];
    callN: number;
  }) => void;
}

/** Pool of a gated opponent's hands: about GATE_POOL_TARGET kept, from at least / at most these many draws. */
const GATE_POOL_TARGET = 120;
const GATE_POOL_MIN_DRAWS = 96;
const GATE_POOL_MAX_DRAWS = 800;
const GATE_POOL_MIN_HANDS = 12;

const gateSuitB = new Int32Array(4);
const gateSuitH = new Int32Array(4);
const gateBoardR = new Int32Array(5);

/** omahaStrongDrawShape without allocating (same answer; the gate calls it on every deal it tries). */
function strongDrawShapeNoAlloc(hole: Card[], board: Card[]): boolean {
  gateSuitB.fill(0);
  gateSuitH.fill(0);
  for (const c of board) gateSuitB[SUIT_INDEX[c.suit]]++;
  for (const c of hole) gateSuitH[SUIT_INDEX[c.suit]]++;
  for (let si = 0; si < 4; si++) if (gateSuitB[si] === 2 && gateSuitH[si] >= 2) return true;
  const nb = Math.min(5, board.length);
  for (let i = 0; i < nb; i++) gateBoardR[i] = RANK_VALUES[board[i].rank];
  let window = false;
  for (let i = 0; i < nb && !window; i++)
    for (let j = i + 1; j < nb; j++)
      if (gateBoardR[i] !== gateBoardR[j] && Math.abs(gateBoardR[i] - gateBoardR[j]) <= 3) {
        window = true;
        break;
      }
  if (!window) return false;
  let near = 0;
  let seen = 0;
  for (const c of hole) {
    const r = RANK_VALUES[c.rank];
    if (seen & (1 << r)) continue;
    let onBoard = false;
    for (let i = 0; i < nb; i++) if (gateBoardR[i] === r) onBoard = true;
    if (onBoard) continue;
    seen |= 1 << r;
    for (let i = 0; i < nb; i++) {
      if (Math.abs(r - gateBoardR[i]) <= 2) {
        near++;
        break;
      }
    }
  }
  return near >= 3;
}

/** The gate's strength of a hand on the current boards (exported for the law). */
export function multiBoardGateScore(hand: Card[], boards: Card[][]): number {
  let s = 0;
  for (const b of boards) {
    s += omahaQuickCategory(hand, b);
    if (b.length < 5 && strongDrawShapeNoAlloc(hand, b)) s += 0.5;
  }
  return s;
}
/** Exported for the law: the allocation-free twin of omahaStrongDrawShape. */
export const strongDrawShapeForGate = strongDrawShapeNoAlloc;
const gateScore = multiBoardGateScore;

/** Score cut for the top `fraction` of `scores` (descending): above `cut` always, at `cut` with probability `pAt`. */
function gateCut(scores: number[], fraction: number): { cut: number; pAt: number } {
  const m = scores.length;
  const want = Math.max(0, Math.min(m, fraction * m));
  if (m === 0 || want >= m) return { cut: -Infinity, pAt: 1 };
  const idx = Math.min(m - 1, Math.floor(want));
  const cut = scores[idx];
  let above = 0;
  let at = 0;
  for (const x of scores) {
    if (x > cut) above++;
    else if (x === cut) at++;
  }
  return { cut, pAt: at > 0 ? Math.max(0, Math.min(1, (want - above) / at)) : 0 };
}

export function simulateCorrelatedMultiBoardEquity(
  holeCards: Card[],
  boards: Card[][],
  numOpponents: number,
  vi: VariantInfo,
  iterations: number,
  oppBands?: Array<[number, number] | null>,
  knownDeadCards: readonly Card[] = [],
  oppReads?: Array<OppPostflopRead | null>,
  extra?: CorrelatedMultiBoardExtra
): CorrelatedMultiBoardEquity {
  // horseEstimatesAreSeededPerNode (see ESTIMATE_SITE): seeded by (node, site, inputs) inside a frame.
  if (estimateEntryWanted())
    return estimateEntry(
      ESTIMATE_SITE.MULTI,
      [
        holeCards,
        boards,
        numOpponents,
        vi,
        iterations,
        oppBands,
        knownDeadCards,
        oppReads,
        extra
          ? [
              Boolean(extra.prefix),
              Boolean(extra.fullBandIsRandom),
              extra.gates?.map((g) =>
                g ? [g.fraction, g.below ?? 0, g.tight ?? 0, g.cont ?? 0] : null
              ) ?? null,
            ]
          : null,
      ],
      () =>
        simulateCorrelatedMultiBoardEquity(
          holeCards,
          boards,
          numOpponents,
          vi,
          iterations,
          oppBands,
          knownDeadCards,
          oppReads,
          extra
        ),
      (r) => r.meanEquity
    );
  const validBoards = boards.filter((b) => Array.isArray(b) && b.length > 0);
  const kBoards = validBoards.length;
  if (kBoards === 0 || holeCards.length < 2) {
    return {
      meanEquity: 0.5,
      boardEquities: [],
      pScoop: 0,
      pHalfOrBetter: 0.5,
      pQuarteredOrWorse: 0,
      pZero: 0.5,
      samples: 0,
    };
  }
  if (kBoards === 1 && !extra) {
    const eq = simulateEquity(
      holeCards,
      validBoards[0],
      numOpponents,
      vi,
      iterations,
      oppBands,
      true,
      undefined,
      undefined,
      undefined,
      knownDeadCards
    );
    return {
      meanEquity: eq,
      boardEquities: [eq],
      pScoop: eq,
      pHalfOrBetter: eq,
      pQuarteredOrWorse: 0,
      pZero: Math.max(0, 1 - eq),
      samples: equitySampleSizeOfLastCall(),
    };
  }

  let iters = iterations;
  if (equityDepth > 1) iters = Math.floor(iters * equityDepth);
  const govScale = equityGovernor.current();
  iters = governedIterations(iters, govScale);
  lastEquitySampleSize = iters;
  equityCallsTotal++;
  equitySamplesTotal += iters;

  const known = new Set<string>();
  for (const c of holeCards) known.add(cardKey(c));
  for (const b of validBoards) for (const c of b) known.add(cardKey(c));
  for (const c of knownDeadCards) known.add(cardKey(c));

  const base = vi.isShortDeck ? SHORT_DECK_CARDS : FULL_DECK;
  const deck = base.filter((c) => !known.has(cardKey(c)));

  let totalBoardCardsNeeded = 0;
  for (let b = 0; b < kBoards; b++) {
    totalBoardCardsNeeded += Math.max(0, 5 - validBoards[b].length);
  }
  const oppHole = vi.isOmaha ? vi.holeCount : holeCards.length;
  const opps = Math.max(1, numOpponents);
  const cardsNeeded = totalBoardCardsNeeded + opps * oppHole;
  if (deck.length < cardsNeeded) {
    return {
      meanEquity: 0.5,
      boardEquities: validBoards.map(() => 0.5),
      pScoop: 0,
      pHalfOrBetter: 0.5,
      pQuarteredOrWorse: 0,
      pZero: 0.5,
      samples: 0,
    };
  }

  const n = deck.length;
  const trialBoards: Card[][] = validBoards.map((src) => {
    const tb = new Array<Card>(5);
    for (let i = 0; i < Math.min(5, src.length); i++) tb[i] = src[i];
    return tb;
  });
  const oppHands: Card[][] = Array.from({ length: opps }, () => new Array<Card>(oppHole));
  const boardSums = new Float64Array(kBoards);

  let totalShareSum = 0;
  let scoops = 0;
  let halfPlus = 0;
  let quartered = 0;
  let zeros = 0;

  // omahaBombPotFacingBetIsPriced extras (absent: nothing below runs, no extra random draw is made and `nLive`
  // stays `n`, so the read is exactly as before).
  const wantPrefix = extra?.prefix === true && !vi.isHiLo;
  const prefixSums = wantPrefix ? new Float64Array(opps + 1) : null;
  const tightSums = wantPrefix ? new Float64Array(opps + 1) : null;
  const iterPrefix = wantPrefix ? new Float64Array(opps + 1) : null;
  let tightN = 0;
  const contSums = wantPrefix ? new Float64Array(opps + 1) : null;
  const callSums = wantPrefix ? new Float64Array(opps + 1) : null;
  let contN = 0;
  let callN = 0;
  const fullBand = (band: [number, number] | null | undefined) =>
    extra?.fullBandIsRandom === true && band != null && band[0] <= 0 && band[1] >= 1;
  let nLive = n;
  /** draw `hand` into deck[at..] uniformly from deck[at..nLive), then into his band unless the band is full */
  const redeal = (at: number, hand: Card[], band: [number, number] | null) => {
    for (let c = 0; c < oppHole; c++) {
      const j = at + c + Math.floor(fastRandom() * (nLive - at - c));
      const tmp = deck[at + c];
      deck[at + c] = deck[j];
      deck[j] = tmp;
    }
    if (band && vi.isOmaha && !(band[0] <= 0 && band[1] >= 1))
      placeOmahaBandCombo(deck, at, nLive, band, oppHole, vi.isHiLo);
    for (let c = 0; c < oppHole; c++) hand[c] = deck[at + c];
  };
  // A gated opponent's hands: drawn once per read from his band, ranked on the current boards, the top `fraction`
  // kept as a pool each deal picks from (no per-deal rejection); `tight` marks the pool hands in his top `tight`.
  let gatedSlot = -1;
  let pool: Card[][] = [];
  let poolTight: boolean[] = [];
  let poolTightDistinct = 0;
  let poolCont: boolean[] | null = null;
  let poolContDistinct = 0;
  const gates = extra?.gates;
  if (gates && vi.isOmaha) {
    for (let o = 0; o < opps && gatedSlot < 0; o++) {
      const g = gates[o];
      if (!g || !(g.fraction > 0) || g.fraction >= 1) continue;
      const band = oppBands ? oppBands[o] : null;
      const m = Math.max(
        GATE_POOL_MIN_DRAWS,
        Math.min(GATE_POOL_MAX_DRAWS, Math.ceil(GATE_POOL_TARGET / g.fraction))
      );
      const drawn: Array<{ h: Card[]; s: number }> = [];
      const probe = new Array<Card>(oppHole);
      const partial = band != null && !(band[0] <= 0 && band[1] >= 1);
      const fromBand = partial ? omahaBandDrawer(deck, n, band, oppHole, vi.isHiLo) : null;
      for (let t = 0; t < m; t++) {
        // his band as placeOmahaBandCombo reads it (a uniform deal when it is full or cannot be placed)
        if (!(fromBand && fromBand(probe))) redeal(0, probe, null);
        drawn.push({ h: probe.slice(), s: gateScore(probe, validBoards) });
      }
      const scores = drawn.map((x) => x.s).sort((x, y) => y - x);
      const main = gateCut(scores, g.fraction);
      const tf = g.tight != null && g.tight > 0 ? Math.min(g.tight, g.fraction) : 0;
      const tc = tf > 0 ? gateCut(scores, tf) : { cut: Infinity, pAt: 0 };
      const passes = (sc: number, cut: number, pAt: number) =>
        sc > cut || (sc === cut && fastRandom() < pAt);
      const below = g.below != null && g.below > 0 ? Math.min(1, g.below) : 0;
      let thin = 0;
      const poolScores: number[] = [];
      for (const x of drawn) {
        if (!passes(x.s, main.cut, main.pAt)) {
          // v3 weighted range: a hand below the cut joins at weight `below` (Bresenham thinning, no draw)
          if (!(below > 0)) continue;
          thin += below;
          if (thin < 1 - 1e-12) continue;
          thin -= 1;
        }
        pool.push(x.h);
        poolScores.push(x.s);
        const t = tf > 0 && passes(x.s, tc.cut, tc.pAt);
        poolTight.push(t);
        if (t) poolTightDistinct++;
      }
      if (pool.length >= GATE_POOL_MIN_HANDS && g.cont != null && g.cont > 0) {
        const cc = gateCut(
          poolScores.slice().sort((x, y) => y - x),
          Math.min(1, g.cont)
        );
        poolCont = poolScores.map((sc) => passes(sc, cc.cut, cc.pAt));
        poolContDistinct = poolCont.filter(Boolean).length;
      }
      if (pool.length >= GATE_POOL_MIN_HANDS) {
        gatedSlot = o;
        extra?.onPool?.(pool.length);
      } else {
        pool = [];
        poolTight = [];
        poolTightDistinct = 0;
        poolCont = null;
        poolContDistinct = 0;
      }
    }
  }
  const stopAt = extra?.stopEarly ? Math.min(iters, extra.stopEarly.after) : Infinity;
  let done = 0;
  // With the extras the showdowns are scored on the integer fast score (HorseOmahaFastScore: the same ORDER as
  // scoreOmahaHi, equal hands equal; only order is compared here), the hero's pairs once per read.
  const fast = wantPrefix && vi.isOmaha && holeCards.length <= 6 && oppHole <= 6;
  const fastTri = fast ? new Int32Array(10 * OMAHA_FAST_TRIPLE_STRIDE) : null;
  const fastBoard = fast ? new Int32Array(5) : null;
  const fastCards = fast ? new Int32Array(6) : null;
  const fastHero = fast ? new Int32Array(15 * 3) : null;
  const fastOpp = fast ? new Int32Array(opps * 15 * 3) : null;
  const fastOppN = fast ? new Int32Array(opps) : null;
  let fastHeroN = 0;
  if (fast && fastCards && fastHero) {
    for (let c = 0; c < holeCards.length; c++) fastCards[c] = omahaFastCard(holeCards[c]);
    fastHeroN = omahaFastPairsInto(fastCards, 0, holeCards.length, fastHero, 0);
  }
  const fastTriples = (tb: Card[], fastTri: Int32Array | null) => {
    if (!fastBoard || !fastTri) return;
    for (let i = 0; i < 5; i++) fastBoard[i] = omahaFastCard(tb[i]);
    let w = 0;
    for (let x = 0; x < 5; x++)
      for (let y = x + 1; y < 5; y++)
        for (let z = y + 1; z < 5; z++) {
          let a = fastBoard[x] >> 2;
          let b2 = fastBoard[y] >> 2;
          let c2 = fastBoard[z] >> 2;
          let t: number;
          if (a < b2) {
            t = a;
            a = b2;
            b2 = t;
          }
          if (b2 < c2) {
            t = b2;
            b2 = c2;
            c2 = t;
          }
          if (a < b2) {
            t = a;
            a = b2;
            b2 = t;
          }
          fastTri[w] = a;
          fastTri[w + 1] = b2;
          fastTri[w + 2] = c2;
          const su = fastBoard[x] & 3;
          fastTri[w + 3] = (fastBoard[y] & 3) === su && (fastBoard[z] & 3) === su ? su : -1;
          w += OMAHA_FAST_TRIPLE_STRIDE;
        }
  };
  // a board already complete has the same triples and the same hero score on every deal
  const fastFixedTri: Array<Int32Array | null> = validBoards.map((vb) =>
    fast && vb.length >= 5 ? new Int32Array(10 * OMAHA_FAST_TRIPLE_STRIDE) : null
  );
  const fastFixedHero: number[] = validBoards.map((vb, b) => {
    const ft = fastFixedTri[b];
    if (!ft || !fastHero) return 0;
    fastTriples(vb, ft);
    return omahaFastBestPre(fastHero, 0, fastHeroN, ft);
  });

  for (let iter = 0; iter < iters; iter++) {
    let iterTight = false;
    let iterCont = false;
    nLive = n;
    let poolHand: Card[] | null = null;
    if (gatedSlot >= 0) {
      // the gated opponent's hand leaves the deck first; the runouts and the others are dealt from the rest
      const pi = Math.floor(fastRandom() * pool.length);
      poolHand = pool[pi];
      iterTight = poolTight[pi];
      iterCont = poolCont !== null && poolCont[pi] === true;
      for (const c of poolHand) {
        const at = deck.indexOf(c);
        nLive--;
        const tmp = deck[nLive];
        deck[nLive] = deck[at];
        deck[at] = tmp;
      }
    }
    // 1. Shuffle `drawCards` cards from the single shared deck (when gatedSlot >= 0, oppHole cards were
    //    already removed from deck[0..nLive) and gatedSlot is not dealt from deck):
    const drawCards = Math.min(nLive, gatedSlot >= 0 ? cardsNeeded - oppHole : cardsNeeded);
    for (let i = 0; i < drawCards; i++) {
      const j = i + Math.floor(fastRandom() * (nLive - i));
      const tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }

    let dealIdx = 0;
    for (let b = 0; b < kBoards; b++) {
      const tb = trialBoards[b];
      for (let i = validBoards[b].length; i < 5; i++) {
        tb[i] = deck[dealIdx++];
      }
    }

    // 2. Deal & range-condition each opponent ONCE for all boards simultaneously:
    for (let o = 0; o < opps; o++) {
      const windowStart = dealIdx;
      const hand = oppHands[o];
      if (o === gatedSlot && poolHand) {
        for (let c = 0; c < oppHole; c++) hand[c] = poolHand[c];
        continue;
      }
      for (let c = 0; c < oppHole; c++) hand[c] = deck[dealIdx++];
      const band = oppBands ? oppBands[o] : null;
      const full = fullBand(band);
      if (band && !full) {
        if (!vi.isOmaha && oppHole === 2) {
          if (placeBandCombo(deck, windowStart, nLive, band, vi.isShortDeck)) {
            hand[0] = deck[windowStart];
            hand[1] = deck[windowStart + 1];
          }
        } else if (
          vi.isOmaha &&
          placeOmahaBandCombo(deck, windowStart, nLive, band, oppHole, vi.isHiLo)
        ) {
          for (let c = 0; c < oppHole; c++) hand[c] = deck[windowStart + c];
        }
      }
      const read = oppReads ? oppReads[o] : null;
      if (read && vi.isOmaha && validBoards[0].length >= 3 && (read.aggrW > 0 || read.raised)) {
        for (let t = 0; t < 2; t++) {
          let anyStrong = false;
          for (let b = 0; b < kBoards; b++) {
            if (omahaQuickCategory(hand, validBoards[b]) >= 3) {
              anyStrong = true;
              break;
            }
          }
          if (anyStrong || fastRandom() >= 0.72) break;
          if (full) redeal(windowStart, hand, null);
          else if (
            band != null &&
            placeOmahaBandCombo(deck, windowStart, nLive, band, oppHole, vi.isHiLo)
          ) {
            for (let c = 0; c < oppHole; c++) hand[c] = deck[windowStart + c];
          }
        }
      }
    }

    // 3. Score every board on the exact same opponent holdings:
    if (fast && fastCards && fastOpp && fastOppN) {
      for (let o = 0; o < opps; o++) {
        const hand = oppHands[o];
        for (let c = 0; c < oppHole; c++) fastCards[c] = omahaFastCard(hand[c]);
        fastOppN[o] = omahaFastPairsInto(fastCards, 0, oppHole, fastOpp, o * 45);
      }
    }
    let iterPotShare = 0;
    for (let b = 0; b < kBoards; b++) {
      const tb = trialBoards[b];
      let heroHi: number;
      const triB = fast ? (fastFixedTri[b] ?? fastTri) : null;
      if (fast && fastHero && triB) {
        if (fastFixedTri[b]) heroHi = fastFixedHero[b];
        else {
          fastTriples(tb, triB);
          heroHi = omahaFastBestPre(fastHero, 0, fastHeroN, triB);
        }
      } else if (vi.isOmaha) {
        populateBoardTripleCache(tb);
        heroHi = scoreOmahaHiCachedBoard(holeCards, tb);
      } else if (holeCards.length === 3) {
        heroHi = scoreBestTwoOfThree(holeCards, tb, vi.isShortDeck);
      } else {
        const all = holeCards.concat(tb);
        heroHi = scoreHoldem(all, all.length, vi.isShortDeck);
      }
      const heroLow = vi.isHiLo ? scoreOmahaLow(holeCards, tb) : Infinity;

      let heroBestHi = true;
      let hiTies = 1;
      if (iterPrefix) iterPrefix[0] += 1 / kBoards;
      let bestLow = heroLow;
      let heroBestLow = heroLow !== Infinity;
      let lowTies = 1;
      let anyLow = heroLow !== Infinity;

      for (let o = 0; o < opps; o++) {
        const hand = oppHands[o];
        let oppHi: number;
        if (fast && fastOpp && fastOppN && triB) {
          oppHi = omahaFastBestPre(fastOpp, o * 45, fastOppN[o], triB);
        } else if (vi.isOmaha) {
          oppHi = scoreOmahaHiCachedBoard(hand, tb);
        } else if (oppHole === 3) {
          oppHi = scoreBestTwoOfThree(hand, tb, vi.isShortDeck);
        } else {
          const all = hand.concat(tb);
          oppHi = scoreHoldem(all, all.length, vi.isShortDeck);
        }
        if (oppHi > heroHi) heroBestHi = false;
        else if (oppHi === heroHi) hiTies++;
        if (iterPrefix && heroBestHi) iterPrefix[o + 1] += 1 / hiTies / kBoards;

        if (vi.isHiLo) {
          const oppLow = scoreOmahaLow(hand, tb);
          if (oppLow !== Infinity) {
            anyLow = true;
            if (oppLow < bestLow) {
              bestLow = oppLow;
              heroBestLow = false;
              lowTies = 1;
            } else if (oppLow === bestLow && bestLow !== Infinity) {
              lowTies++;
            }
          }
        } else if (!heroBestHi) {
          break;
        }
      }

      const hiShare = heroBestHi ? 1 / hiTies : 0;
      const bShare =
        !vi.isHiLo || !anyLow
          ? hiShare
          : hiShare * 0.5 + (heroBestLow && bestLow !== Infinity ? 0.5 / lowTies : 0);
      boardSums[b] += bShare;
      iterPotShare += bShare / kBoards;
    }

    totalShareSum += iterPotShare;
    done++;
    if (iterPrefix && prefixSums && tightSums) {
      for (let m = 0; m <= opps; m++) {
        prefixSums[m] += iterPrefix[m];
        if (iterTight) tightSums[m] += iterPrefix[m];
        if (iterCont && contSums && callSums) {
          contSums[m] += iterPrefix[m];
          if (!iterTight) callSums[m] += iterPrefix[m];
        }
        iterPrefix[m] = 0;
      }
      if (iterTight) tightN++;
      if (iterCont) {
        contN++;
        if (!iterTight) callN++;
      }
    }
    if (done === stopAt && prefixSums && tightSums && extra?.stopEarly) {
      const pre = Array.from(prefixSums, (x) => x / done);
      const tight = Array.from(tightSums, (x) => (tightN > 0 ? x / tightN : 0));
      if (extra.onCont && poolCont !== null && contSums && callSums)
        extra.onCont({
          cont: Array.from(contSums, (x) => (contN > 0 ? x / contN : 0)),
          contN,
          contHands: poolContDistinct,
          call: Array.from(callSums, (x) => (callN > 0 ? x / callN : 0)),
          callN,
        });
      if (extra.stopEarly.clear(pre, done, tight, tightN, gatedSlot >= 0 ? poolTightDistinct : 0))
        break;
    }
    if (iterPotShare >= 0.85) scoops++;
    if (iterPotShare >= 0.48) halfPlus++;
    const quarterCeil = kBoards >= 3 ? 0.35 : 0.28;
    if (iterPotShare > 0.001 && iterPotShare <= quarterCeil) quartered++;
    if (iterPotShare <= 0.001) zeros++;
  }

  const inv = 1 / Math.max(1, done);
  const boardEquities: number[] = new Array(kBoards);
  for (let b = 0; b < kBoards; b++) boardEquities[b] = boardSums[b] * inv;

  return {
    meanEquity: totalShareSum * inv,
    boardEquities,
    pScoop: scoops * inv,
    pHalfOrBetter: halfPlus * inv,
    pQuarteredOrWorse: quartered * inv,
    pZero: zeros * inv,
    samples: done,
    ...(prefixSums && tightSums
      ? {
          prefixEquity: Array.from(prefixSums, (x) => x * inv),
          tightPrefixEquity: Array.from(tightSums, (x) => (tightN > 0 ? x / tightN : 0)),
          tightSamples: tightN,
          tightHands: gatedSlot >= 0 ? poolTightDistinct : 0,
          gated: gatedSlot >= 0,
          ...(poolCont !== null && contSums && callSums
            ? {
                contPrefixEquity: Array.from(contSums, (x) => (contN > 0 ? x / contN : 0)),
                contSamples: contN,
                contHands: poolContDistinct,
                callPrefixEquity: Array.from(callSums, (x) => (callN > 0 ? x / callN : 0)),
                callSamples: callN,
              }
            : {}),
        }
      : {}),
  };
}
