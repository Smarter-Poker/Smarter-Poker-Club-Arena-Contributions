/**
 * THE PER-OPPONENT BET READ (omahaBetReadIsPerOpponent, default OFF; EMERG lane CR2, 2026-11-20).
 *
 * LIVEGRADE CR-2 (PLO5 heads-up, Nov 17-19, real cards): Horse folds to one frequent bettor's wagers forgo
 * +15.9 +/- 3.5 bb each (n 640); folds to another person's wagers are correct (-8.6 +/- 5.7, n 106). The
 * facing-bet verdicts price every bettor's bluff share with the POPULATION prior for the street and size: the
 * only per-person composition input (OmahaFacingBetEvRead.sizeShown) was a stub no learner ever wrote
 * (OPEN-ITEMS L13). This module is that read, built and applied by ONE rule for every opponent (person or Horse).
 *
 * WHAT IS KEPT, per opponent and game (PLO4 / PLO5 cash, table and Lightning together), by street (flop, turn,
 * river) and size bucket of the FIRST bet of the street (share of the pot before the bet: small <= 0.505,
 * mid <= 0.805, big above; raises are not kept):
 *   bets   how many such bets he made;
 *   seen   on how many hands he acted on that street (the bet frequency's denominator);
 *   shown  how many of those bets ended with his hand tabled at showdown;
 *   value  how many of the shown ones were VALUE when the bet was made: his shown hole cards with the board AS
 *          IT WAS ON THAT STREET (exactly two hole and three board cards) beat at least OMAHA_BET_READ_VALUE_BEATS
 *          of the holdings of his own size drawn from the unseen cards (card-seeded sample).
 * The same counts summed over every PERSON (the action log's origin; the facing-bet priors the read moves are
 * measured on persons' bets) are the POPULATION cell. Every count ages (recency weighting): each street
 * a player acts on multiplies his cells of that street by OMAHA_BET_READ_DECAY first, and the population's by
 * OMAHA_BET_READ_POP_DECAY, so bets / seen stays a frequency on one clock.
 *
 * PUBLIC ONLY. Cards enter only from a showdown reveal (the hand's public record: hand_history.hole_cards, which
 * stores revealed holdings only, or the live completed-hand observation's shownHoleCards, filled from the same
 * reveal), and only for a player the showdown lists as not mucked. A folded or mucked hand never enters.
 *
 * LATER BARRELS. The same counts are also kept for the streets on which he had made the first bet of the previous
 * street (cells2 / seen2): what his second and third barrels contained when shown, and how often he fires them.
 *
 * SCOPE OF THE READ (lead 12:22 AM Chicago Nov 20, from LIVEGRADE-2's measured realization of Horse calls: flop
 * .56, turn .71, river .98): it answers for the river at every size, and for a later barrel on the turn; never the
 * flop and never a first turn bet (no first-call widening where calls realize little). HorseLogic also requires a
 * heads-up pot (offline, the multiway folds it would call lose on both days).
 *
 * THE ESTIMATE of the share of his bets in a cell that are not value, given the consumer's population prior q0. The
 * population he is read against is every OTHER person (leave one out: one regular can be most of a cell's bets):
 *  - below OMAHA_BET_READ_MIN_SHOWN shown bets in his cell: q0 exactly (source 'population');
 *  - SHOWN signal (selection-bias corrected): shown hands over-represent value for every bettor, so his shown
 *    non-value share is read against the other persons' shown non-value share in the same cell, never as a raw
 *    share: qS = q0 * sHim / sPop, sHim shrunk toward sPop by OMAHA_BET_READ_PRIOR_SHOWN pseudo-observations (and
 *    qS = q0 while the others have fewer than OMAHA_BET_READ_POP_MIN_SHOWN shown bets there);
 *  - FREQUENCY signal: if his value bets come at the others' rate, every bet he makes beyond their frequency is
 *    not value: qF = 1 - (1 - q0) * fPop / fHim, fHim shrunk toward fPop by OMAHA_BET_READ_PRIOR_SEEN pseudo-hands;
 *  - q = (qS + qF) / 2, clamped to [OMAHA_BET_READ_Q_MIN, OMAHA_BET_READ_Q_MAX] (source 'person').
 * The consumer prices with q in place of its population prior (OmahaFacingBetEvRead.betRead).
 *
 * Memory only, rebuilt at every boot from the same public hand rows the style read rebuilds from
 * (HorseExploitHydrator: 72 h, up to 12,000 hands; hole_cards and the board are added to that read), so the read
 * survives the daily restart without a table or a migration. PLO6, PLO8, tournaments, bomb pots and multi-board
 * hands are never learned, so they never have a read.
 *
 * MODE SPLIT (omahaBetReadIsModeSplit, default OFF; EMERG lane MODE-READ, 2026-11-20). The learner also files each
 * hand into the rows of its own public mode (table / Lightning) and keeps two more cells per street: the first bet
 * after a checked-through street (the turn stab) and his first raise of a wager he did not make. omahaBetReadModeOf
 * reads his mode cell shrunk toward his own pooled cell against the same-mode persons; omahaBetReadModeBluffShare
 * turns it into a share with the shown signal above and a CALIBRATED frequency signal (OMAHA_BET_READ_FREQ_SLOPE,
 * provenance population_all_cards_capped: an anonymous population curve fitted offline on every player's cards with
 * no player above 20% of a cell, never keyed by player). Still public only: no card argument, no unshown card.
 */
import type { Card } from '../types.js';
import {
  keyedRecord,
  noteRecordRead,
  peopleKeyOfRecordKey,
  withOwnReference,
  noteRecordWrite,
  recordCensusOn,
  recordKeyOf,
  type KeyedRecord,
  type PotFraction,
  type RecordCounts,
  type RecordKey,
} from './HorseRecordKey.js';
import { scoreOmahaHiPartial } from './HorseEval.js';
import {
  OMAHA_BET_READ_FAST_DECAY,
  OMAHA_RECENCY_SPIRAL_MAX_PSEUDO,
  omahaBlendRecencyCell,
  omahaFastTimeDecay,
  omahaFoldSpiralPseudoNonValue,
  omahaPooledShiftZ2,
} from './HorseOmahaOwnRecordRecency.js';

export const OMAHA_BET_READ_VARIANTS: ReadonlySet<string> = new Set(['plo4', 'plo5']);
export type OmahaBetReadStreet = 'flop' | 'turn' | 'river';
export type OmahaBetReadBucket = 'small' | 'mid' | 'big';
export const OMAHA_BET_READ_STREETS: readonly OmahaBetReadStreet[] = ['flop', 'turn', 'river'];
export const OMAHA_BET_READ_BUCKETS: readonly OmahaBetReadBucket[] = ['small', 'mid', 'big'];

/** Shown bets in his cell before his own evidence is used (G7 offline: 4; fit compared 4 / 6 / 8). */
export const OMAHA_BET_READ_MIN_SHOWN = 4;
/** Pseudo-observations of the population's shown non-value share behind his. */
export const OMAHA_BET_READ_PRIOR_SHOWN = 8;
/** Pseudo-hands of the population's bet frequency behind his. */
export const OMAHA_BET_READ_PRIOR_SEEN = 30;
/**
 * Each street he acts on ages his cells of that street by this factor first. Measured on the fit day (offline,
 * CR2.md): 0.99 / 0.997 / 0.999 / 0.9995 all moved fewer folds and graded worse than 1 on the 48 h data, so the
 * shipped clock is 1 and recency is the memory's own window: the boot rebuild reads the last 72 h and the engine
 * restarts daily. The population uses the same clock, so its leave-one-out subtraction is exact.
 */
export const OMAHA_BET_READ_DECAY = 1;
export const OMAHA_BET_READ_POP_DECAY = 1;
/** A shown hand is value when it beats at least this share of holdings on the board of its street. */
export const OMAHA_BET_READ_VALUE_BEATS = 0.8;
/** Holdings sampled for that share (card-seeded). */
export const OMAHA_BET_READ_VALUE_SAMPLES = 240;
/** The population cell needs this many shown bets before the shown signal is read against it. */
export const OMAHA_BET_READ_POP_MIN_SHOWN = 12;
export const OMAHA_BET_READ_Q_MIN = 0.02;
export const OMAHA_BET_READ_Q_MAX = 0.65;
/** Rows kept (least recently touched dropped first). */
export const OMAHA_BET_READ_MAX_ROWS = 20000;

export function omahaBetReadBucketOf(potFrac: number): OmahaBetReadBucket {
  return potFrac <= 0.505 ? 'small' : potFrac <= 0.805 ? 'mid' : 'big';
}

interface Cell {
  bets: number;
  shown: number;
  value: number;
  /** omahaPeoplePriorCountsHiddenBets: his bets never shown although he did not win them uncontested (he folded
   *  later in the hand, or reached the showdown and mucked): public events only; read only with that option on */
  hidden: number;
}
interface Row {
  seen: Record<OmahaBetReadStreet, number>;
  cells: Record<OmahaBetReadStreet, Record<OmahaBetReadBucket, Cell>>;
  /** LATER BARRELS: the streets on which he had made the first bet of the street before and acted again (his
   *  chance to fire the next barrel), and the first bets he made on them, by size */
  seen2: Record<OmahaBetReadStreet, number>;
  cells2: Record<OmahaBetReadStreet, Record<OmahaBetReadBucket, Cell>>;
  /** omahaBetReadIsModeSplit: the streets that came after a checked-through street (nobody wagered on the street
   *  before) and the first bets he made on them, by size (the turn stab) */
  seenX: Record<OmahaBetReadStreet, number>;
  cellsX: Record<OmahaBetReadStreet, Record<OmahaBetReadBucket, Cell>>;
  /** omahaBetReadIsModeSplit: the streets on which he faced a wager he had not made, and his first raise on them */
  seenR: Record<OmahaBetReadStreet, number>;
  cellR: Record<OmahaBetReadStreet, Cell>;
  /** Parallel fast-decay layer only: latest deterministic hand timestamp seen per street (ms, 0 when unset). */
  lastAtMs?: Record<OmahaBetReadStreet, number>;
  /** Parallel fast-decay layer only (omahaFacingBetOwnRecordPosteriorPrices): his last OMAHA_OWN_SHOWN_RING shown
   *  turn/river first bets, oldest first, each at full weight (a count, not a clock) */
  shownRing?: OmahaOwnShownBet[];
}
/** One shown turn/river first bet of the count-based recent layer (omahaFacingBetOwnRecordPosteriorPrices). */
export interface OmahaOwnShownBet {
  readonly street: 'turn' | 'river';
  readonly bucket: OmahaBetReadBucket;
  readonly value: boolean;
  /** the hand's own time (ms; 0 when the hand carried none) */
  readonly atMs: number;
}
/** The count-based recent layer's length: his last 40 shown turn/river first bets (the reaction limit of the
 *  lane's change bars, and the count at which a change of the frequent player's size reaches 2.5 SE). */
export const OMAHA_OWN_SHOWN_RING = 40;
function cell0(): Cell {
  return { bets: 0, shown: 0, value: 0, hidden: 0 };
}
const streetCells = (): Record<OmahaBetReadStreet, Record<OmahaBetReadBucket, Cell>> => ({
  flop: { small: cell0(), mid: cell0(), big: cell0() },
  turn: { small: cell0(), mid: cell0(), big: cell0() },
  river: { small: cell0(), mid: cell0(), big: cell0() },
});
const emptyRow = (): Row => ({
  seen: { flop: 0, turn: 0, river: 0 },
  cells: streetCells(),
  seen2: { flop: 0, turn: 0, river: 0 },
  cells2: streetCells(),
  seenX: { flop: 0, turn: 0, river: 0 },
  cellsX: streetCells(),
  seenR: { flop: 0, turn: 0, river: 0 },
  cellR: { flop: cell0(), turn: cell0(), river: cell0() },
});

/** The learner line a bet cell family records (HorseRecordKey.RecordLine): every first bet of the street (`any`), the
 *  first bets after his own first bet of the street before (`barrel`), after a checked-through street (`checked`). */
export type OmahaRecordLine = 'any' | 'barrel' | 'checked';
/** THE CELL ACCESSOR (with seenAt and raiseCellOf): every write and every read of a row's cells goes through it, so a
 *  reader and the writer name a cell by one key (law aRecordReadOrWriteUsesTheSharedKey). */
function familyOf(
  r: Row,
  line: OmahaRecordLine
): Record<OmahaBetReadStreet, Record<OmahaBetReadBucket, Cell>> {
  return line === 'barrel' ? r.cells2 : line === 'checked' ? r.cellsX : r.cells;
}
function seenAt(r: Row, line: OmahaRecordLine | 'raise'): Record<OmahaBetReadStreet, number> {
  return line === 'raise'
    ? r.seenR
    : line === 'barrel'
      ? r.seen2
      : line === 'checked'
        ? r.seenX
        : r.seen;
}
function raiseCellOf(r: Row, st: OmahaBetReadStreet): Cell {
  return r.cellR[st];
}
/** The key of one learner cell (HorseRecordKey.recordKeyOf; the store's fixed dimensions filled in). */
function cellKeyOf(
  game: string,
  street: OmahaBetReadStreet,
  line: OmahaRecordLine,
  bucket: OmahaBetReadBucket,
  counts: RecordCounts
): RecordKey {
  return recordKeyOf({
    store: 'omahaBetRead',
    game: game as 'plo4' | 'plo5',
    street,
    line,
    bands: 'learner',
    band: bucket,
    pot: 'any',
    field: 'any',
    counts,
    value: 'beats80',
  });
}

/** The clocks in use: the exported constants; omahaBetReadFitDecay changes them for an offline fit only. */
const decay = { person: OMAHA_BET_READ_DECAY, pop: OMAHA_BET_READ_POP_DECAY };
/** OFFLINE FIT SEAM (no production caller): the clocks a fit or replay compares; called before any hand is learned. */
export function omahaBetReadFitDecay(person: number, pop: number): void {
  if (person > 0 && person <= 1 && pop > 0 && pop <= 1) {
    decay.person = person;
    decay.pop = pop;
  }
}

/** Per opponent: `${userId lower}|${variant}`; population: `*|${variant}`. */
let rows = new Map<string, Row>();
/** Parallel fast-decay recency layer (omahaOwnRecordIsRecencyWeighted; decay = OMAHA_BET_READ_FAST_DECAY). */
let fastRows = new Map<string, Row>();
/** The rows whose streets were also counted in the population (a person's; a Horse's never are). */
let mePerson = new Set<string>();
let handsSeen = new Set<string>();

/**
 * GRADING SEAM (no production caller; server/src/benchmark/HorseGradeHarness.ts only): the learner's whole state as
 * one opaque store, so a grading harness can give each simulated world its OWN read. Production keeps the one
 * module store it starts with and never calls these. Root of the probe/mirror null drift (2026-11-27): with one
 * shared store, the world that plays a deal second read the first world's learning of that same deal.
 */
export interface OmahaBetReadStore {
  readonly __omahaBetReadStore: true;
}
interface StoreState {
  rows: Map<string, Row>;
  fastRows: Map<string, Row>;
  mePerson: Set<string>;
  handsSeen: Set<string>;
}
/** A new, empty store (not installed). */
export function omahaBetReadNewStore(): OmahaBetReadStore {
  const st: StoreState = {
    rows: new Map(),
    fastRows: new Map(),
    mePerson: new Set(),
    handsSeen: new Set(),
  };
  return st as unknown as OmahaBetReadStore;
}
/** A deep copy of a store (not installed). */
export function omahaBetReadCloneStore(store: OmahaBetReadStore): OmahaBetReadStore {
  return structuredClone(store as unknown as StoreState) as unknown as OmahaBetReadStore;
}
/** Monotonically increasing mutation epoch incremented on learn, reset, store swap, and long-window changes. */
let betReadEpoch = 0;
/** Current store mutation epoch (cache invalidation key for consumers such as HorseOmahaBombPotFacingBetPriced). */
export function omahaBetReadEpoch(): number {
  return betReadEpoch;
}
/** Cache-key version token combining store mutation epoch and active read-window state. */
export function omahaBetReadVersion(): string {
  return `${betReadEpoch}|${activeLong ? 1 : 0}|${activeRecency ? 1 : 0}|${activeRecencyAtMs}`;
}

/** Install `store` as the one every learn/read uses; returns the store that was installed before. */
export function omahaBetReadUseStore(store: OmahaBetReadStore): OmahaBetReadStore {
  const before: StoreState = { rows, fastRows, mePerson, handsSeen };
  const st = store as unknown as StoreState;
  rows = st.rows;
  fastRows = st.fastRows;
  mePerson = st.mePerson;
  handsSeen = st.handsSeen;
  betReadEpoch++;
  return before as unknown as OmahaBetReadStore;
}
const HANDS_SEEN_MAX = 50000;

/**
 * OPPONENT RECORD LONG WINDOW (2026-12-01, PLO-OWNER lead-12 lane INFRA; option omahaOwnRecordReadsLongWindow,
 * default OFF).
 *
 * WHY. This store is memory only, rebuilt at boot from the last EXPLOIT_HYDRATION_WINDOW_HOURS (72) of hands a person
 * was dealt into, plus what the worker learned since. A person who makes a rare bet a few times a month never has an
 * own record here, so the evidence order (own record -> people -> equilibrium) stops at the people cell for him every
 * time (lead-9 NLOF2; measured in the lane's BUILD.md).
 *
 * WHAT. A LONG LAYER: a separate store of the hands OLDER than the boot read, up to the configured window, each added
 * with its AGE WEIGHT 2^(-age / half-life). A read inside omahaBetReadWithLongWindow(true, ...) (the option on) sums,
 * cell by cell, the recent store and the long layer; every other read is the recent store's, untouched (the flag-off
 * read is the read of before, value for value). The weighted counts are fractional: an old or thin record is a SMALL
 * sample to every estimate that shrinks a person's cell toward the population (OMAHA_BET_READ_PRIOR_SHOWN / _SEEN,
 * the minimum shown), so a stale read weighs by its age and its sample, with no clamp added. A read made with the long
 * layer STATES ITS WINDOW (field `window`). It needs OMAHA_BET_READ_DECAY = OMAHA_BET_READ_POP_DECAY = 1 (counts that
 * add); with another clock it refuses to load. The population cells grow the same way (people only, as before).
 */
export interface OpponentRecordWindow {
  /** the recent store's horizon in hours: the boot read (EXPLOIT_HYDRATION_WINDOW_HOURS) plus the hands since */
  readonly recentHours: number;
  /** the long layer's horizon in days */
  readonly longDays: number;
  /** the age weight's half-life in days */
  readonly halfLifeDays: number;
  /** the long layer holds hands accepted up to this time (epoch ms): the recent store's boot cutoff */
  readonly throughMs: number;
  /** when the long layer was built (epoch ms; ages are counted from here) */
  readonly loadedAtMs: number;
  /** hands the long layer holds */
  readonly hands: number;
}
/** The recent store's horizon in hours (HorseExploitHydrator.EXPLOIT_HYDRATION_WINDOW_HOURS; a law pins the two). */
export const OPPONENT_RECORD_RECENT_HOURS = 72;
/** The age weight of a hand `ageMs` old: 2^(-age / half-life); 1 at age 0, a half at one half-life. */
export function opponentRecordAgeWeight(ageMs: number, halfLifeDays: number): number {
  if (!(halfLifeDays > 0) || !Number.isFinite(ageMs)) return 0;
  return Math.pow(2, -Math.max(0, ageMs) / (halfLifeDays * 86_400_000));
}
/** One stored hand of the long layer: its key, accept time, game, speed and the increments the learner computed. */
export interface OmahaBetReadStoredHand {
  readonly handKey: string;
  readonly atMs: number;
  readonly variant: string;
  readonly speed: OmahaBetReadSpeed | null;
  readonly incs: readonly OmahaBetReadIncrement[];
}
interface LongLayer {
  /** the recent store's rows it belongs to (the production store) */
  baseRows: Map<string, Row>;
  long: StoreState;
  window: OpponentRecordWindow;
}
let longLayer: LongLayer | null = null;
/** The long layer the reads of this moment add (inside omahaBetReadWithLongWindow(true)); null otherwise. */
let activeLong: LongLayer | null = null;

function withInstalled<T>(st: StoreState, fn: () => T): T {
  const before: StoreState = { rows, fastRows, mePerson, handsSeen };
  rows = st.rows;
  fastRows = st.fastRows;
  mePerson = st.mePerson;
  handsSeen = st.handsSeen;
  try {
    return fn();
  } finally {
    rows = before.rows;
    fastRows = before.fastRows;
    mePerson = before.mePerson;
    handsSeen = before.handsSeen;
  }
}

/**
 * A long-layer builder for the INSTALLED (production) store: add() the stored hands (any number of calls, so a worker
 * can build it in slices), then commit() makes it the layer reads may add. A hand the recent store holds is skipped.
 * Null when the clock is not 1 (counts would not add).
 */
export function omahaBetReadLongBuilder(window: {
  longDays: number;
  halfLifeDays: number;
  throughMs: number;
  nowMs: number;
}): {
  add(hands: readonly OmahaBetReadStoredHand[]): number;
  commit(): OpponentRecordWindow;
} | null {
  if (decay.person !== 1 || decay.pop !== 1) return null;
  const baseRows = rows;
  const baseSeen = handsSeen;
  const long: StoreState = {
    rows: new Map(),
    fastRows: new Map(),
    mePerson: new Set(),
    handsSeen: new Set(),
  };
  let hands = 0;
  return {
    add(list) {
      let added = 0;
      withInstalled(long, () => {
        for (const h of list) {
          if (!h || !h.handKey || baseSeen.has(h.handKey) || handsSeen.has(h.handKey)) continue;
          const v = String(h.variant ?? '').toLowerCase();
          if (!OMAHA_BET_READ_VARIANTS.has(v) || !Array.isArray(h.incs)) continue;
          const w = opponentRecordAgeWeight(window.nowMs - h.atMs, window.halfLifeDays);
          if (!(w > 0)) continue;
          handsSeen.add(h.handKey);
          omahaBetReadApply(h.incs, v, omahaBetReadSpeedOf(h.speed), w);
          added++;
        }
      });
      hands += added;
      return added;
    },
    commit() {
      const w: OpponentRecordWindow = Object.freeze({
        recentHours: OPPONENT_RECORD_RECENT_HOURS,
        longDays: window.longDays,
        halfLifeDays: window.halfLifeDays,
        throughMs: window.throughMs,
        loadedAtMs: window.nowMs,
        hands,
      });
      longLayer = { baseRows, long, window: w };
      betReadEpoch++;
      return w;
    },
  };
}

/** The long layer's window, or null when none is loaded. */
export function omahaBetReadLongWindow(): OpponentRecordWindow | null {
  return longLayer?.window ?? null;
}

/**
 * Runs `fn` with every read adding the long layer when `on` and a long layer is loaded for the installed store;
 * otherwise exactly `fn()`. Learning inside is unchanged (the recent store learns; the long layer never does).
 */
export function omahaBetReadWithLongWindow<T>(on: boolean, fn: () => T): T {
  if (!on || !longLayer || rows !== longLayer.baseRows || activeLong) return fn();
  activeLong = longLayer;
  try {
    return fn();
  } finally {
    activeLong = null;
  }
}

/** Whether omahaOwnRecordOf blends each opponent's 72h cell with his parallel fast-decay cell (default false). */
let activeRecency = false;
/** Deterministic decision timestamp (ms, from actionHistory) for read-time fast-layer aging (0 when absent). */
let activeRecencyAtMs = 0;
/** Count of omahaOwnRecordOf reads that blended a fast-decay cell or fold-spiral adjustment (receipt mark). */
let recencyRowsBlended = 0;

/**
 * Runs `fn` with omahaOwnRecordOf applying the two-window regime-shift recency blend + fold-spiral breaker
 * when `on` is true. `decisionAtMs` is an optional deterministic timestamp from the hand's actionHistory.
 */
export function omahaBetReadWithRecency<T>(on: boolean, fn: () => T, decisionAtMs = 0): T {
  const nextAt = on && Number.isFinite(decisionAtMs) && decisionAtMs > 0 ? decisionAtMs : 0;
  if (on === activeRecency && nextAt === activeRecencyAtMs) return fn();
  const prevOn = activeRecency;
  const prevAt = activeRecencyAtMs;
  activeRecency = on;
  activeRecencyAtMs = nextAt;
  try {
    return fn();
  } finally {
    activeRecency = prevOn;
    activeRecencyAtMs = prevAt;
  }
}

/** Current count of recency-blended omahaOwnRecordOf reads (used to check if recency acted in a decision). */
export function omahaBetReadRecencyBlendedMark(): number {
  return recencyRowsBlended;
}

/** Whether omahaOwnRecordOf is currently inside an active recency-blend frame. */
export function omahaBetReadRecencyActive(): boolean {
  return activeRecency;
}

/** How many reads have taken a long-layer row since the process started (the frame's receipt reads the change). */
let longRowsTaken = 0;
export function omahaBetReadLongRowsTaken(): number {
  return longRowsTaken;
}

/** The window the current read states (inside omahaBetReadWithLongWindow(true) with a layer loaded), else null. */
export function omahaBetReadActiveWindow(): OpponentRecordWindow | null {
  return activeLong?.window ?? null;
}

/** TEST AND REPLAY SEAM: drop the long layer. */
export function omahaBetReadDropLong(): void {
  longLayer = null;
  activeLong = null;
  betReadEpoch++;
}

const sumCell = (a: Cell, b: Cell): Cell => ({
  bets: a.bets + b.bets,
  shown: a.shown + b.shown,
  value: a.value + b.value,
  hidden: a.hidden + b.hidden,
});
const sumStreets = (
  a: Record<OmahaBetReadStreet, number>,
  b: Record<OmahaBetReadStreet, number>
): Record<OmahaBetReadStreet, number> => ({
  flop: a.flop + b.flop,
  turn: a.turn + b.turn,
  river: a.river + b.river,
});
const sumCells = (
  a: Record<OmahaBetReadStreet, Record<OmahaBetReadBucket, Cell>>,
  b: Record<OmahaBetReadStreet, Record<OmahaBetReadBucket, Cell>>
): Record<OmahaBetReadStreet, Record<OmahaBetReadBucket, Cell>> => {
  const out = streetCells();
  for (const st of OMAHA_BET_READ_STREETS)
    for (const bk of OMAHA_BET_READ_BUCKETS) out[st][bk] = sumCell(a[st][bk], b[st][bk]);
  return out;
};
/**
 * THE ONE OPPONENT RECORD (option opponentRecordIsOnePerPlayer, default OFF; lane SEATJOIN 2026-12-05, bars SJ13/SJ17).
 * The per-player rows of this learner live in the player's one record (his lifetime, every worker, from hand_history),
 * built by the SAME arithmetic (omahaBetReadRecordRowsOf: this learner's increments of a hand, applied to a scratch
 * store). While a decision runs inside omahaBetReadWithRecordRows, a read of a player the decision's record packet
 * covers takes HIS rows from the record and nothing from this worker's store (an absent row is no record, never the
 * 72-hour store's); the population rows stay this store's. Outside it (the option off) every read is as before.
 */
export type OmahaBetReadRecordRow = Row;
/** Per covered player (lower-case id): his rows by `${variant}` or `${variant}|${speed}`. */
export type OmahaBetReadRecordRows = Readonly<Record<string, Readonly<Record<string, Row>>>>;
let recordRows: OmahaBetReadRecordRows | null = null;
/** A person row key's player and the rest (`${user}|${variant}[|${speed}]`); null for a population row. */
function splitPersonKey(k: string): [string, string] | null {
  if (k.startsWith('*|')) return null;
  const i = k.indexOf('|');
  return i > 0 ? [k.slice(0, i), k.slice(i + 1)] : null;
}
/** The decision worker's install (OpponentRecordDecision.installDecisionRecord): this decision's covered players' rows,
 *  or null (nothing covered: every read as before). Bumps betReadEpoch on change so memoized readers never serve stale reads. */
export function omahaBetReadSetRecordRows(byUser: OmahaBetReadRecordRows | null): void {
  if (recordRows === byUser) return;
  recordRows = byUser;
  betReadEpoch++;
}
export function omahaBetReadWithRecordRows<T>(
  byUser: OmahaBetReadRecordRows | null | undefined,
  fn: () => T
): T {
  if (!byUser) return fn();
  const before = recordRows;
  recordRows = byUser;
  betReadEpoch++;
  try {
    return fn();
  } finally {
    recordRows = before;
    betReadEpoch++;
  }
}
/** Run `fn` with recordRows masked to null (keeps shadow / off decisions strictly isolated when a record packet is installed). */
export function omahaBetReadWithoutRecordRows<T>(fn: () => T): T {
  if (recordRows === null) return fn();
  const before = recordRows;
  recordRows = null;
  betReadEpoch++;
  try {
    return fn();
  } finally {
    recordRows = before;
    betReadEpoch++;
  }
}
/** The sum of two rows (a new object); the record adds a hand's rows to a player's rows with it. */
export function omahaBetReadRowSum(a: Row | undefined, b: Row): Row {
  const add = (x: unknown, y: unknown): unknown => {
    if (typeof y === 'number') return (typeof x === 'number' ? x : 0) + y;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(y as object))
      out[k] = add(
        (x as Record<string, unknown> | undefined)?.[k],
        (y as Record<string, unknown>)[k]
      );
    return out;
  };
  return add(a, b) as Row;
}
/** A row read from a stored record: exactly the shape of an empty row, every leaf a finite non-negative number. */
export function omahaBetReadValidRow(x: unknown): x is Row {
  const same = (shape: unknown, v: unknown): boolean => {
    if (typeof shape === 'number') return typeof v === 'number' && Number.isFinite(v) && v >= 0;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const ks = Object.keys(shape as object);
    if (Object.keys(v).length !== ks.length) return false;
    return ks.every((k) =>
      same((shape as Record<string, unknown>)[k], (v as Record<string, unknown>)[k])
    );
  };
  return same(emptyRow(), x);
}
/**
 * One hand's per-player rows (lower-case id -> rows by `${variant}` / `${variant}|${speed}`), by this learner's own
 * arithmetic on a scratch store: the record's writer. Pure: the installed store and ambient flags are untouched.
 */
export function omahaBetReadRecordRowsOf(
  incs: readonly OmahaBetReadIncrement[],
  variant: string,
  speed: OmahaBetReadSpeed | null
): Map<string, Record<string, Row>> {
  const scratch: StoreState = {
    rows: new Map(),
    fastRows: new Map(),
    mePerson: new Set(),
    handsSeen: new Set(),
  };
  const long = activeLong;
  const rec = recordRows;
  const recencyOn = activeRecency;
  const recencyAt = activeRecencyAtMs;
  const ownCellPending = omahaRecordOwnCellReadPending;
  activeLong = null;
  recordRows = null;
  activeRecency = false;
  activeRecencyAtMs = 0;
  omahaRecordOwnCellReadPending = false;
  try {
    withInstalled(scratch, () => {
      omahaBetReadApply(incs, variant, speed, 1);
    });
  } finally {
    activeLong = long;
    recordRows = rec;
    activeRecency = recencyOn;
    activeRecencyAtMs = recencyAt;
    omahaRecordOwnCellReadPending = ownCellPending;
  }
  const out = new Map<string, Record<string, Row>>();
  for (const [k, r] of scratch.rows) {
    const sp = splitPersonKey(k);
    if (!sp) continue;
    const m = out.get(sp[0]) ?? {};
    m[sp[1]] = r;
    out.set(sp[0], m);
  }
  return out;
}

/** A decision's read of a row: a covered player's one-record row (THE ONE OPPONENT RECORD), else rowGet's. */
function recordOrStoreRow(k: string): Row | undefined {
  if (recordRows) {
    const sp = splitPersonKey(k);
    const mine = sp ? recordRows[sp[0]] : undefined;
    if (mine) return mine[sp![1]];
  }
  return rowGet(k);
}
/** A read's row: the recent store's, plus the long layer's when one is active (a new object; neither is touched).
 *  Never the record's: what this worker's population holds (the leave-one-out subtracts it). */
function rowGet(k: string): Row | undefined {
  const a = rows.get(k);
  if (!activeLong) return a;
  const b = activeLong.long.rows.get(k);
  if (!b) return a;
  longRowsTaken++;
  if (!a) return b;
  return {
    seen: sumStreets(a.seen, b.seen),
    cells: sumCells(a.cells, b.cells),
    seen2: sumStreets(a.seen2, b.seen2),
    cells2: sumCells(a.cells2, b.cells2),
    seenX: sumStreets(a.seenX, b.seenX),
    cellsX: sumCells(a.cellsX, b.cellsX),
    seenR: sumStreets(a.seenR, b.seenR),
    cellR: {
      flop: sumCell(a.cellR.flop, b.cellR.flop),
      turn: sumCell(a.cellR.turn, b.cellR.turn),
      river: sumCell(a.cellR.river, b.cellR.river),
    },
  };
}
/** Whether a row's player is a person counted in the population (the recent store's or the active long layer's). */
function inPopulation(k: string): boolean {
  return mePerson.has(k) || (activeLong?.long.mePerson.has(k) ?? false);
}
/** The statement a read carries: the active long layer's window, or nothing (the recent store, as before). */
const windowStatement = (): { window?: OpponentRecordWindow } =>
  activeLong ? { window: activeLong.window } : {};

const rowKey = (userId: string, variant: string): string => `${userId.toLowerCase()}|${variant}`;
/** omahaBetReadIsModeSplit: the opponent's row of one mode (`${userId lower}|${variant}|${speed}`). */
const modeKey = (userId: string, variant: string, speed: OmahaBetReadSpeed): string =>
  `${userId.toLowerCase()}|${variant}|${speed}`;
export type OmahaBetReadSpeed = 'table' | 'lightning';
/** The hand's or decision's mode for the split read: 'table' or 'lightning', null for anything else. */
export function omahaBetReadSpeedOf(speed: unknown): OmahaBetReadSpeed | null {
  return speed === 'table' || speed === 'lightning' ? speed : null;
}
function rowOf(k: string): Row {
  let r = rows.get(k);
  if (r) rows.delete(k);
  else r = emptyRow();
  rows.set(k, r);
  while (rows.size > OMAHA_BET_READ_MAX_ROWS) rows.delete(rows.keys().next().value!);
  return r;
}

function fastRowOf(k: string): Row {
  let r = fastRows.get(k);
  if (r) fastRows.delete(k);
  else r = emptyRow();
  fastRows.set(k, r);
  while (fastRows.size > OMAHA_BET_READ_MAX_ROWS) fastRows.delete(fastRows.keys().next().value!);
  return r;
}

/** One action of the public action log, as hand_history and the completed-hand observation carry it. */
export interface OmahaBetReadAction {
  userId?: string;
  user_id?: string;
  action: string;
  amount?: number | null;
  stage: string;
  origin?: string;
  timestamp?: number | null;
  publicNode?: { pot?: number; toCall?: number } | null;
}

/** One completed hand, public fields only. */
export interface OmahaBetReadHand {
  handKey: string;
  variant: string;
  /** 'cash' only is learned */
  mode: 'cash' | 'tournament';
  actions: readonly OmahaBetReadAction[];
  /** the final board (one board) */
  board: readonly unknown[] | null;
  /** revealed holdings by user id (showdown reveal only) */
  shown: ReadonlyMap<string, readonly unknown[]>;
  /** the showdown list: a player not listed, or listed as mucked, never counts as shown */
  showdown?: ReadonlyArray<{ user_id: string; mucked?: boolean }> | null;
  bombPot?: boolean;
  boardCount?: number;
  /** omahaBetReadIsModeSplit: the hand's public memory domain speed ('table' or 'lightning'); absent or anything
   *  else: the hand is learned into the pooled rows only */
  speed?: string | null;
  /** Optional deterministic hand timestamp in epoch ms (from created_at or action timestamps; never Date.now()). */
  handTimestampMs?: number | null;
}

function omahaBetReadHandTimeMs(hand: OmahaBetReadHand): number {
  if (
    typeof hand.handTimestampMs === 'number' &&
    Number.isFinite(hand.handTimestampMs) &&
    hand.handTimestampMs > 0
  ) {
    return hand.handTimestampMs;
  }
  let best = 0;
  for (const a of hand.actions ?? []) {
    const t = a?.timestamp;
    if (typeof t === 'number' && Number.isFinite(t) && t > best) best = t;
  }
  return best;
}

const RANKS = '23456789TJQKA';
const SUITS: readonly string[] = ['clubs', 'diamonds', 'hearts', 'spades'];
/**
 * A card in the engine's shape ({rank, suit}), or the stored board's text form (rank then suit name, e.g. the
 * hand_history board strings); '10' is read as 'T'. Null when not a card.
 */
export function omahaBetReadCard(c: unknown): Card | null {
  let rank: string;
  let suit: string;
  if (typeof c === 'string') {
    const name = SUITS.find((x) => c.toLowerCase().endsWith(x));
    if (!name) return null;
    rank = c.slice(0, c.length - name.length);
    suit = name;
  } else {
    if (!c || typeof c !== 'object') return null;
    rank = String((c as { rank?: unknown }).rank ?? '');
    suit = String((c as { suit?: unknown }).suit ?? '').toLowerCase();
  }
  if (rank === '10') rank = 'T';
  if (rank.length !== 1 || !RANKS.includes(rank) || !SUITS.includes(suit)) return null;
  return { rank, suit } as Card;
}

function seedOf(cards: readonly Card[]): number {
  let h = 0x811c9dc5;
  for (const c of cards.map((x) => `${x.rank}${x.suit}`).sort())
    for (let i = 0; i < c.length; i++) {
      h ^= c.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  return h >>> 0 || 1;
}

/**
 * The share of holdings of his own size (drawn from the cards unseen to him: the deck less his cards and the
 * board) that his hand beats on this board, ties counted half. Card-seeded sample: a pure function of the cards.
 */
export function omahaBetReadBeatsShare(
  hole: readonly Card[],
  board: readonly Card[]
): number | null {
  if (board.length < 3 || board.length > 5 || hole.length < 4 || hole.length > 5) return null;
  const known = new Set([...hole, ...board].map((c) => `${c.rank}${c.suit}`));
  if (known.size !== hole.length + board.length) return null;
  const deck: Card[] = [];
  for (const suit of SUITS)
    for (const rank of RANKS) if (!known.has(`${rank}${suit}`)) deck.push({ rank, suit } as Card);
  const mine = scoreOmahaHiPartial([...hole], [...board]);
  let a = seedOf([...hole, ...board]);
  const rnd = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const n = hole.length;
  const opp: Card[] = new Array(n);
  let beats = 0;
  for (let s = 0; s < OMAHA_BET_READ_VALUE_SAMPLES; s++) {
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(rnd() * (deck.length - i));
      const t = deck[i];
      deck[i] = deck[j];
      deck[j] = t;
      opp[i] = deck[i];
    }
    const v = scoreOmahaHiPartial(opp, [...board]);
    if (mine > v) beats += 1;
    else if (mine === v) beats += 0.5;
  }
  return beats / OMAHA_BET_READ_VALUE_SAMPLES;
}

const STREET_BOARD: Readonly<Record<string, number>> = { flop: 3, turn: 4, river: 5 };
/** Action origins of the Horse policy: the population cell is the PERSONS' (the facing-bet priors are measured on
 *  persons' bets), so a Horse's street is kept in his own row only. */
const HORSE_ORIGINS: ReadonlySet<string> = new Set(['horse_policy', 'horse_fallback']);

export interface OmahaBetReadIncrement {
  userId: string;
  /** the player's actions on the street came from the Horse policy (the action log's origin) */
  horse: boolean;
  /** he made the first bet of the previous street (a bet here is his second or later barrel) */
  barrelOpp: boolean;
  street: OmahaBetReadStreet;
  bet: {
    bucket: OmahaBetReadBucket;
    shown: boolean;
    value: boolean;
    /** omahaPeoplePriorCountsHiddenBets: not shown, and he folded later or the hand reached a showdown */
    hidden?: boolean;
  } | null;
  /** omahaBetReadIsModeSplit: nobody wagered on the previous postflop street (always false on the flop) */
  checkedThrough?: boolean;
  /** omahaBetReadIsModeSplit: he acted facing a wager he had not made (not the first bettor of the street) */
  facedWager?: boolean;
  /** omahaBetReadIsModeSplit: his first raise of the street, shown and value as for a bet */
  raise?: { shown: boolean; value: boolean } | null;
}

/** What one completed hand adds: per player, per street he acted on, the first bet of the street he made. Pure. */
export function omahaBetReadIncrementsOf(hand: OmahaBetReadHand): OmahaBetReadIncrement[] {
  const out: OmahaBetReadIncrement[] = [];
  const shownOf = (uid: string): Card[] | null => {
    const low = uid.toLowerCase();
    const sd = hand.showdown?.find((s) => s?.user_id?.toLowerCase() === low);
    if (!sd || sd.mucked === true) return null;
    for (const [k, v] of hand.shown)
      if (k.toLowerCase() === low) {
        const cards = v.map(omahaBetReadCard);
        return cards.every((c): c is Card => c !== null) ? (cards as Card[]) : null;
      }
    return null;
  };
  const board = (hand.board ?? []).map(omahaBetReadCard);
  const boardOk = board.every((c): c is Card => c !== null);
  let pot = 0;
  let stage = '';
  let streetBet = false;
  let acted = new Set<string>();
  let betters = new Set<string>();
  const horses = new Set<string>();
  let prevFirst: string | null = null;
  let curFirst: string | null = null;
  // omahaBetReadIsModeSplit: whether the previous postflop street was checked through, who faced a wager, and
  // each player's first raise of the street (shown / value exactly as for a bet)
  let checkedThrough = false;
  let faced = new Set<string>();
  let raisers = new Map<string, { shown: boolean; value: boolean }>();
  const valueOf = (uid: string, need: number): { shown: boolean; value: boolean } => {
    const cards = shownOf(uid);
    let value = false;
    if (cards && boardOk && board.length >= need) {
      const share = omahaBetReadBeatsShare(cards, board.slice(0, need) as Card[]);
      value = share !== null && share >= OMAHA_BET_READ_VALUE_BEATS;
    }
    return { shown: cards !== null, value };
  };
  const flush = (): void => {
    if (STREET_BOARD[stage])
      for (const uid of acted)
        if (!betters.has(uid))
          out.push({
            userId: uid,
            horse: horses.has(uid),
            barrelOpp: prevFirst === uid,
            street: stage as OmahaBetReadStreet,
            bet: null,
            checkedThrough,
            facedWager: faced.has(uid),
            raise: raisers.get(uid) ?? null,
          });
  };
  for (const a of hand.actions) {
    if (!a || typeof a.stage !== 'string') continue;
    if (a.stage !== stage) {
      flush();
      checkedThrough =
        STREET_BOARD[stage] !== undefined && STREET_BOARD[a.stage] !== undefined && !streetBet;
      prevFirst = STREET_BOARD[stage] ? curFirst : null;
      curFirst = null;
      stage = a.stage;
      streetBet = false;
      acted = new Set();
      betters = new Set();
      faced = new Set();
      raisers = new Map();
    }
    const uid = a.userId ?? a.user_id;
    if (uid && HORSE_ORIGINS.has(String(a.origin ?? ''))) horses.add(uid);
    const amount = Number.isFinite(a.amount) ? Math.max(0, a.amount as number) : 0;
    const potBefore =
      a.publicNode && Number.isFinite(a.publicNode.pot) ? (a.publicNode.pot as number) : pot;
    const need = STREET_BOARD[stage];
    if (uid && need && ['bet', 'check', 'call', 'raise', 'all_in', 'fold'].includes(a.action)) {
      const toCall =
        a.publicNode && Number.isFinite(a.publicNode.toCall)
          ? (a.publicNode.toCall as number)
          : null;
      const isFirstBet =
        !streetBet &&
        (a.action === 'bet' || (a.action === 'all_in' && (toCall === null || toCall <= 0.005)));
      if (isFirstBet && potBefore > 0 && amount > 0 && !betters.has(uid)) {
        const v = valueOf(uid, need);
        betters.add(uid);
        curFirst = uid;
        out.push({
          userId: uid,
          horse: horses.has(uid),
          barrelOpp: prevFirst === uid,
          street: stage as OmahaBetReadStreet,
          bet: { bucket: omahaBetReadBucketOf(amount / potBefore), shown: v.shown, value: v.value },
          checkedThrough,
          facedWager: false,
          raise: null,
        });
      } else if (streetBet && !betters.has(uid)) {
        // he acts facing a wager he did not make (omahaBetReadIsModeSplit's raise cell)
        faced.add(uid);
        const isRaise =
          amount > 0 &&
          (a.action === 'raise' || (a.action === 'all_in' && (toCall === null || toCall > 0.005)));
        if (isRaise && !raisers.has(uid)) raisers.set(uid, valueOf(uid, need));
      }
      if (['bet', 'raise', 'all_in'].includes(a.action) && amount > 0) streetBet = true;
      acted.add(uid);
    }
    pot += amount;
  }
  flush();
  // omahaPeoplePriorCountsHiddenBets: a bet not shown is hidden when it ended in a VOLUNTARY give-up (he checked a
  // street and then folded to a bet on it) or a muck at the showdown (he never folded, two or more players listed);
  // a fold facing a raise of his own wager is not counted (a value hand can be outdrawn or priced out), nor a bet he
  // won uncontested (public events only; lead ruling 2026-11-27)
  const foldedUids = new Set<string>();
  const giveUps = new Set<string>();
  let st = '';
  let checked = new Set<string>();
  for (const a of hand.actions) {
    if (!a || typeof a.stage !== 'string') continue;
    if (a.stage !== st) {
      st = a.stage;
      checked = new Set();
    }
    const uid = (a.userId ?? a.user_id)?.toLowerCase();
    if (!uid) continue;
    if (a.action === 'fold') {
      if (checked.has(uid)) giveUps.add(uid);
      foldedUids.add(uid);
    } else if (a.action === 'check') checked.add(uid);
  }
  const showdownHeld = (hand.showdown ?? []).filter((s) => s && s.user_id).length >= 2;
  for (const inc of out)
    if (inc.bet && !inc.bet.shown) {
      const u = inc.userId.toLowerCase();
      inc.bet.hidden = giveUps.has(u) || (!foldedUids.has(u) && showdownHeld);
    }
  return out;
}

/**
 * Learn one completed hand (idempotent per handKey). Only PLO4 / PLO5 cash, one board, no bomb pot. Never throws.
 */
export function omahaBetReadLearn(
  hand: OmahaBetReadHand,
  /** OPPONENT RECORD LONG WINDOW: told the hand's increments once learned (the durable record's writer) */
  sink?: (incs: readonly OmahaBetReadIncrement[], speed: OmahaBetReadSpeed | null) => void
): boolean {
  try {
    const variant = String(hand.variant ?? '').toLowerCase();
    if (!OMAHA_BET_READ_VARIANTS.has(variant) || hand.mode !== 'cash') return false;
    if (hand.bombPot === true || (hand.boardCount ?? 1) !== 1) return false;
    if (!hand.handKey || handsSeen.has(hand.handKey)) return false;
    handsSeen.add(hand.handKey);
    while (handsSeen.size > HANDS_SEEN_MAX) handsSeen.delete(handsSeen.values().next().value!);
    const incs = omahaBetReadIncrementsOf(hand);
    const speed = omahaBetReadSpeedOf(hand.speed);
    omahaBetReadApply(incs, variant, speed, 1, omahaBetReadHandTimeMs(hand));
    betReadEpoch++;
    if (sink)
      try {
        sink(incs, speed);
      } catch {
        /* the durable record's writer never unlearns the hand */
      }
    return true;
  } catch {
    return false;
  }
}

/**
 * One hand's increments into the INSTALLED store with weight `w`: 1 for a hand the learner learns (exactly the
 * arithmetic of before: x * d + 1, c += 1), the hand's age weight for the long layer (OPPONENT RECORD LONG WINDOW).
 * omahaBetReadIsModeSplit: the same hand is also kept in the rows of its own mode (table / Lightning), the opponent's
 * and the persons' population's; a hand without a known speed goes to the pooled rows only.
 */
/** The cell families one increment belongs to: every first bet's (`any`), after a checked-through street, and his barrel. */
function linesOf(inc: OmahaBetReadIncrement): OmahaRecordLine[] {
  const out: OmahaRecordLine[] = ['any'];
  if (inc.checkedThrough === true) out.push('checked');
  if (inc.barrelOpp) out.push('barrel');
  return out;
}

function omahaBetReadApply(
  incs: readonly OmahaBetReadIncrement[],
  variant: string,
  speed: OmahaBetReadSpeed | null,
  w: number,
  atMs = 0
): void {
  const pop = rowOf(`*|${variant}`);
  const popMode = speed ? rowOf(`*|${variant}|${speed}`) : null;
  for (const inc of incs) {
    const me = rowOf(rowKey(inc.userId, variant));
    if (!inc.horse) mePerson.add(rowKey(inc.userId, variant));
    const meMode = speed ? rowOf(modeKey(inc.userId, variant, speed)) : null;
    if (meMode && !inc.horse && speed) mePerson.add(modeKey(inc.userId, variant, speed));
    const targets: Array<readonly [Row, number]> = [[me, decay.person]];
    if (!inc.horse) targets.push([pop, decay.pop]);
    if (meMode) targets.push([meMode, decay.person]);
    if (popMode && !inc.horse) targets.push([popMode, decay.pop]);
    for (const [r, d] of targets) {
      // one clock per row and street: every cell of the street ages with the street's opportunity count, so
      // bets / seen stays a frequency and shown / value stay on the same clock. Each line the increment belongs to is
      // one cell family, written through the one accessor (familyOf / seenAt)
      for (const line of linesOf(inc)) {
        const seen = seenAt(r, line);
        seen[inc.street] = seen[inc.street] * d + w;
        const fam = familyOf(r, line)[inc.street];
        for (const b of OMAHA_BET_READ_BUCKETS) {
          const c = fam[b];
          c.bets *= d;
          c.shown *= d;
          c.value *= d;
          c.hidden *= d;
        }
        if (inc.bet) {
          const c = fam[inc.bet.bucket];
          c.bets += w;
          if (inc.bet.shown) c.shown += w;
          if (inc.bet.value) c.value += w;
          if (inc.bet.hidden === true) c.hidden += w;
          if (recordCensusOn()) {
            noteRecordWrite(cellKeyOf(variant, inc.street, line, inc.bet.bucket, 'shown'));
            // shownAndHidden reads c.shown + c.hidden, so any shown or hidden bet writes into it
            // (including river bets in production where called river bettors are tabled and hidden === false).
            if (inc.bet.shown || inc.bet.hidden === true)
              noteRecordWrite(
                cellKeyOf(variant, inc.street, line, inc.bet.bucket, 'shownAndHidden')
              );
          }
        }
      }
      if (inc.facedWager === true) {
        const seenR = seenAt(r, 'raise');
        seenR[inc.street] = seenR[inc.street] * d + w;
        const c = raiseCellOf(r, inc.street);
        c.bets *= d;
        c.shown *= d;
        c.value *= d;
        c.hidden *= d;
        if (inc.raise) {
          c.bets += w;
          if (inc.raise.shown) c.shown += w;
          if (inc.raise.value) c.value += w;
        }
      }
    }
    // Parallel fast-decay recency layer (omahaOwnRecordIsRecencyWeighted): chronological live/boot hands only (w === 1),
    // per-opponent pooled row only; zero census writes so record-census expectations are unchanged.
    if (w === 1) {
      const fr = fastRowOf(rowKey(inc.userId, variant));
      let dTime = 1;
      let addW = 1;
      let isOutOfOrder = false;
      if (atMs > 0) {
        const last = (fr.lastAtMs ??= { flop: 0, turn: 0, river: 0 });
        const prevAt = last[inc.street];
        if (prevAt > 0) {
          if (atMs > prevAt) {
            dTime = omahaFastTimeDecay(atMs - prevAt);
            last[inc.street] = atMs;
          } else if (atMs < prevAt) {
            addW = omahaFastTimeDecay(prevAt - atMs);
            isOutOfOrder = true;
          }
        } else {
          last[inc.street] = atMs;
        }
      }
      // Apply elapsed-time decay uniformly across ALL four lines of `inc.street` before advancing, so barrel/checked/raise
      // never lose decay when an `any`-only hand advances `last[inc.street]`.
      if (dTime < 1) {
        for (const allLine of ['any', 'barrel', 'checked'] as const) {
          const s = seenAt(fr, allLine);
          s[inc.street] *= dTime;
          const fam = familyOf(fr, allLine)[inc.street];
          for (const b of OMAHA_BET_READ_BUCKETS) {
            const c = fam[b];
            c.bets *= dTime;
            c.shown *= dTime;
            c.value *= dTime;
            c.hidden *= dTime;
          }
        }
        const sR = seenAt(fr, 'raise');
        sR[inc.street] *= dTime;
        const cR = raiseCellOf(fr, inc.street);
        cR.bets *= dTime;
        cR.shown *= dTime;
        cR.value *= dTime;
        cR.hidden *= dTime;
      }
      // omahaFacingBetOwnRecordPosteriorPrices: the count-based recent layer keeps his last OMAHA_OWN_SHOWN_RING shown
      // turn/river first bets in hand-time order (an older hand learned late goes to its place; no weight, no clock)
      if (inc.bet && inc.bet.shown && (inc.street === 'turn' || inc.street === 'river'))
        omahaOwnShownRingAdd(fr, {
          street: inc.street,
          bucket: inc.bet.bucket,
          value: inc.bet.value,
          atMs: atMs > 0 ? atMs : 0,
        });
      // Out-of-order historical hands add with their age weight `addW` without decaying newer counts.
      const fd = isOutOfOrder ? 1 : OMAHA_BET_READ_FAST_DECAY;
      for (const line of linesOf(inc)) {
        const seen = seenAt(fr, line);
        seen[inc.street] = seen[inc.street] * fd + addW;
        const fam = familyOf(fr, line)[inc.street];
        for (const b of OMAHA_BET_READ_BUCKETS) {
          const c = fam[b];
          c.bets *= fd;
          c.shown *= fd;
          c.value *= fd;
          c.hidden *= fd;
        }
        if (inc.bet) {
          const c = fam[inc.bet.bucket];
          c.bets += addW;
          if (inc.bet.shown) c.shown += addW;
          if (inc.bet.value) c.value += addW;
          if (inc.bet.hidden === true) c.hidden += addW;
        }
      }
      if (inc.facedWager === true) {
        const seenR = seenAt(fr, 'raise');
        seenR[inc.street] = seenR[inc.street] * fd + addW;
        const c = raiseCellOf(fr, inc.street);
        c.bets *= fd;
        c.shown *= fd;
        c.value *= fd;
        c.hidden *= fd;
        if (inc.raise) {
          c.bets += addW;
          if (inc.raise.shown) c.shown += addW;
          if (inc.raise.value) c.value += addW;
        }
      }
    }
  }
}

/** What a decision reads about one bettor's bet in one cell (decayed counts). */
export interface OmahaBetRead {
  source: 'person' | 'population';
  street: OmahaBetReadStreet;
  bucket: OmahaBetReadBucket;
  /** 1: any first bet of the street (river only); 2: his second or later barrel (he bet the street before) */
  barrel: 1 | 2;
  shown: number;
  value: number;
  bets: number;
  seen: number;
  popShown: number;
  popValue: number;
  popBets: number;
  popSeen: number;
  /** omahaBetReadIsModeSplit: the read is the mode-split one (omahaBetReadModeOf); its share follows
   *  omahaBetReadModeBluffShare */
  modeSplit?: true;
  /** omahaBetReadIsModeSplit: the bettor's previous-street line ('x' checked through, 'b' he made the first wager,
   *  'c' another player did) or 'r' for his raise */
  line?: OmahaBetReadLine;
  speed?: OmahaBetReadSpeed | null;
  /** omahaBetReadIsModeSplit: the frequency-to-composition slope of the cell (OMAHA_BET_READ_FREQ_SLOPE) */
  beta?: number;
  /** OPPONENT RECORD LONG WINDOW: the window this read came from (absent: the recent store, as before) */
  window?: OpponentRecordWindow;
}

/** The read of one bettor's first bet of a street at this size. Null outside PLO4 / PLO5 or for a raise. */
export function omahaBetReadOf(
  userId: string | null | undefined,
  variant: string,
  street: string,
  potFrac: number,
  isRaise: boolean,
  /** the faced bet is his second or later barrel (he made the first bet of the previous street) */
  laterBarrel = false
): OmahaBetRead | null {
  const v = String(variant ?? '').toLowerCase();
  if (!userId || !OMAHA_BET_READ_VARIANTS.has(v) || isRaise || !Number.isFinite(potFrac))
    return null;
  // SCOPE (lead 12:22 AM Chicago, LIVEGRADE-2 realization): the river at every size, and a later barrel (turn or
  // river); never the flop and never a first turn bet (no first-call widening where calls realize .56 / .71)
  if (street !== 'river' && !(street === 'turn' && laterBarrel)) return null;
  const st = street as OmahaBetReadStreet;
  const bucket = omahaBetReadBucketOf(potFrac);
  const barrel: 1 | 2 = laterBarrel ? 2 : 1;
  const me = recordOrStoreRow(rowKey(userId, v));
  const pop = recordOrStoreRow(`*|${v}`);
  const line: OmahaRecordLine = barrel === 2 ? 'barrel' : 'any';
  if (recordCensusOn()) noteRecordRead(cellKeyOf(v, st, line, bucket, 'shown'));
  const mine = me ? familyOf(me, line) : undefined;
  const all = pop ? familyOf(pop, line) : undefined;
  const c = mine?.[st][bucket] ?? cell0();
  const pAll = all?.[st][bucket] ?? cell0();
  // LEAVE ONE OUT: he is compared with every OTHER person (one regular can be most of the population's bets in a
  // cell, and a comparison with himself would erase his own signal). A Horse is never in the population.
  const inPop = inPopulation(rowKey(userId, v));
  // THE ONE OPPONENT RECORD: the population holds what THIS store learned of him, so that is what leaves it
  const ownRow = recordRows ? rowGet(rowKey(userId, v)) : me;
  const cOut = recordRows ? (ownRow ? familyOf(ownRow, line)[st][bucket] : cell0()) : c;
  const p = inPop
    ? {
        bets: Math.max(0, pAll.bets - cOut.bets),
        shown: Math.max(0, pAll.shown - cOut.shown),
        value: Math.max(0, pAll.value - cOut.value),
      }
    : pAll;
  const mySeen = (me ? seenAt(me, line)[st] : undefined) ?? 0;
  const popSeenAll = (pop ? seenAt(pop, line)[st] : undefined) ?? 0;
  const ownSeen = recordRows ? ((ownRow ? seenAt(ownRow, line)[st] : undefined) ?? 0) : mySeen;
  const popSeen = inPop ? Math.max(0, popSeenAll - ownSeen) : popSeenAll;
  return {
    source: c.shown >= OMAHA_BET_READ_MIN_SHOWN - 1e-9 ? 'person' : 'population',
    street: st,
    bucket,
    barrel,
    shown: c.shown,
    value: c.value,
    bets: c.bets,
    seen: mySeen,
    popShown: p.shown,
    popValue: p.value,
    popBets: p.bets,
    popSeen,
    ...windowStatement(),
  };
}

/** Tunable constants of the estimate (fit and test seam; production uses the exported defaults). */
export interface OmahaBetReadParams {
  minShown: number;
  priorShown: number;
  priorSeen: number;
}
export const OMAHA_BET_READ_DEFAULT_PARAMS: Readonly<OmahaBetReadParams> = Object.freeze({
  minShown: OMAHA_BET_READ_MIN_SHOWN,
  priorShown: OMAHA_BET_READ_PRIOR_SHOWN,
  priorSeen: OMAHA_BET_READ_PRIOR_SEEN,
});

/**
 * THE ONE RULE: the share of his bets in this cell that are not value, from the consumer's population prior q0
 * and the read. q0 exactly when the read is absent or below the minimum sample.
 */
export function omahaBetReadBluffShare(
  q0: number,
  read: OmahaBetRead | null | undefined,
  params: Readonly<OmahaBetReadParams> = OMAHA_BET_READ_DEFAULT_PARAMS
): number {
  if (!read || !(q0 > 0) || !(q0 < 1)) return q0;
  if (read.modeSplit === true) return omahaBetReadModeBluffShare(q0, read, params);
  if (read.shown < params.minShown - 1e-9) return q0;
  let qS = q0;
  if (read.popShown >= OMAHA_BET_READ_POP_MIN_SHOWN) {
    const sPop = Math.max(0.02, Math.min(0.98, (read.popShown - read.popValue) / read.popShown));
    const sHim =
      (sPop * params.priorShown + (read.shown - read.value)) / (params.priorShown + read.shown);
    qS = (q0 * sHim) / sPop;
  }
  let qF = q0;
  if (read.popSeen > 0 && read.popBets > 0) {
    const fPop = read.popBets / read.popSeen;
    const fHim = (fPop * params.priorSeen + read.bets) / (params.priorSeen + read.seen);
    if (fHim > 0) qF = 1 - ((1 - q0) * fPop) / fHim;
  }
  const q = (qS + qF) / 2;
  return Math.max(OMAHA_BET_READ_Q_MIN, Math.min(OMAHA_BET_READ_Q_MAX, q));
}

// ───────────────────────── omahaBetReadIsModeSplit (default OFF) ─────────────────────────

export type OmahaBetReadLine = 'x' | 'b' | 'c' | 'r';

/**
 * omahaBetReadIsModeSplit: his mode cell is shrunk toward his own pooled cell by this many pseudo-chances (bet
 * frequency) and OMAHA_BET_READ_MODE_PRIOR_SHOWN pseudo-shown bets (composition); the population he is read
 * against is the persons' population OF THE SAME MODE (leave one out). Builder's choice, compared offline
 * (MODE-READ.md: 20 and 60 graded alike).
 */
export const OMAHA_BET_READ_MODE_PRIOR_SEEN = 20;
export const OMAHA_BET_READ_MODE_PRIOR_SHOWN = 4;
/** The frequency signal acts alone once his mode cell has this many chances (shrinkage included). */
export const OMAHA_BET_READ_MODE_MIN_SEEN = 20;

/**
 * FREQUENCY -> COMPOSITION CALIBRATION (provenance population_all_cards_capped). For a cell (street, his
 * previous-street line), the slope of a player's TRUE non-value share of his first bets (every player's cards
 * from the hand facts, offline) on his fire rate relative to the persons' population (his rate / theirs), one
 * point per person and week, weighted by his bets with no person above 20% of a cell's weight (the frequent
 * bettor is capped), PLO4/PLO5 cash heads-up, Oct 15 to Nov 14 2026 (MODE-READ.md, work/m2.py). Anonymous and
 * never keyed by player: a population curve. The read uses it as q = q0 + slope x (fHim / fPop - 1).
 * The raise cell has no calibrated slope (0: composition from shown raises only).
 */
export const OMAHA_BET_READ_FREQ_SLOPE: Readonly<
  Record<'turn' | 'river', Readonly<Record<OmahaBetReadLine, number>>>
> = Object.freeze({
  turn: Object.freeze({ x: 0.218, b: 0.475, c: 0.06, r: 0 }),
  river: Object.freeze({ x: 0.167, b: 0.187, c: 0.249, r: 0 }),
});
export const OMAHA_BET_READ_FREQ_SLOPE_PROVENANCE = 'population_all_cards_capped';

/**
 * omahaBetReadIsModeSplit: the realization of a heads-up turn call where the mode-split read acts (provenance
 * own_cards_history: the chips the Horses' own heads-up turn calls of persons' bets won back over their all-in
 * equity, Nov 17 to Nov 20 12:13 AM, LIVEGRADE-2: in position .84 +/- .14, out of position .60 +/- .15).
 */
export const OMAHA_BET_READ_TURN_REALIZATION: Readonly<{
  inPosition: number;
  outOfPosition: number;
}> = Object.freeze({ inPosition: 0.84, outOfPosition: 0.6 });

/**
 * omahaBetReadIsModeSplit: the bettor's previous-street line from the public action log: 'b' when he made the first
 * wager of the previous postflop street, 'c' when another player made it, 'x' when nobody wagered on it.
 */
export function omahaBetReadLineOf(
  history:
    | ReadonlyArray<{ stage?: string; seat?: number; action?: string; amount?: number }>
    | undefined,
  street: string,
  seat: number
): 'x' | 'b' | 'c' {
  const prev = street === 'river' ? 'turn' : street === 'turn' ? 'flop' : null;
  if (!prev || !Array.isArray(history)) return 'x';
  for (const a of history) {
    if (a?.stage !== prev) continue;
    if (
      (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') &&
      Number(a.amount) > 0
    )
      return a.seat === seat ? 'b' : 'c';
  }
  return 'x';
}

/**
 * omahaBetReadIsModeSplit: the read of one bettor's wager in one MODE (table or Lightning), on the turn or the river:
 * his first bet of the street by his previous-street line (checked through: the stab cell; he bet before: the
 * barrel cell; otherwise every first bet of the street) and size, or his raise. His mode cell is shrunk toward his
 * own pooled cell (OMAHA_BET_READ_MODE_PRIOR_SEEN / _SHOWN); the population is the other persons of the same mode.
 * Public only (his actions and his showdown reveals). Null outside PLO4 / PLO5, off the turn and river, or when the
 * mode is unknown.
 */
export function omahaBetReadModeOf(
  userId: string | null | undefined,
  variant: string,
  street: string,
  potFrac: number,
  isRaise: boolean,
  line: 'x' | 'b' | 'c',
  speed: unknown
): OmahaBetRead | null {
  const v = String(variant ?? '').toLowerCase();
  const sp = omahaBetReadSpeedOf(speed);
  if (!userId || !sp || !OMAHA_BET_READ_VARIANTS.has(v) || !Number.isFinite(potFrac)) return null;
  if (street !== 'turn' && street !== 'river') return null;
  const st: 'turn' | 'river' = street;
  const bucket = omahaBetReadBucketOf(potFrac);
  const useLine: OmahaBetReadLine = isRaise ? 'r' : line;
  const recLine: OmahaRecordLine | 'raise' =
    useLine === 'r' ? 'raise' : useLine === 'x' ? 'checked' : useLine === 'b' ? 'barrel' : 'any';
  if (recordCensusOn() && recLine !== 'raise')
    noteRecordRead(cellKeyOf(v, st, recLine, bucket, 'shown'));
  const cellOf = (r: Row | undefined): Cell =>
    !r ? cell0() : recLine === 'raise' ? raiseCellOf(r, st) : familyOf(r, recLine)[st][bucket];
  const seenOf = (r: Row | undefined): number => (!r ? 0 : seenAt(r, recLine)[st]);
  const mineM = recordOrStoreRow(modeKey(userId, v, sp));
  const mineP = recordOrStoreRow(rowKey(userId, v));
  const popM = recordOrStoreRow(`*|${v}|${sp}`);
  const cM = cellOf(mineM);
  const cP = cellOf(mineP);
  const sM = seenOf(mineM);
  const sP = seenOf(mineP);
  // the hierarchy: his mode cell, shrunk toward his own pooled cell
  const kSeen = sP > 0 ? OMAHA_BET_READ_MODE_PRIOR_SEEN : 0;
  const kShown = cP.shown > 0 ? Math.min(OMAHA_BET_READ_MODE_PRIOR_SHOWN, cP.shown) : 0;
  const seen = sM + kSeen;
  const bets = cM.bets + (kSeen > 0 ? (kSeen * cP.bets) / sP : 0);
  const shown = cM.shown + kShown;
  const value = cM.value + (kShown > 0 ? (kShown * cP.value) / cP.shown : 0);
  // the persons of the same mode, leave one out
  const inPop = inPopulation(modeKey(userId, v, sp));
  const pAll = cellOf(popM);
  const popSeenAll = seenOf(popM);
  // THE ONE OPPONENT RECORD: the population holds what THIS store learned of him, so that is what leaves it
  const ownM = recordRows ? rowGet(modeKey(userId, v, sp)) : mineM;
  const cMOut = recordRows ? cellOf(ownM) : cM;
  const p = inPop
    ? {
        bets: Math.max(0, pAll.bets - cMOut.bets),
        shown: Math.max(0, pAll.shown - cMOut.shown),
        value: Math.max(0, pAll.value - cMOut.value),
      }
    : pAll;
  const popSeen = inPop ? Math.max(0, popSeenAll - (recordRows ? seenOf(ownM) : sM)) : popSeenAll;
  const acts =
    shown >= OMAHA_BET_READ_MIN_SHOWN - 1e-9 || sM + kSeen >= OMAHA_BET_READ_MODE_MIN_SEEN - 1e-9;
  return {
    source: acts ? 'person' : 'population',
    street: st,
    bucket,
    barrel: useLine === 'b' ? 2 : 1,
    shown,
    value,
    bets,
    seen,
    popShown: p.shown,
    popValue: p.value,
    popBets: p.bets,
    popSeen,
    modeSplit: true,
    line: useLine,
    speed: sp,
    beta: OMAHA_BET_READ_FREQ_SLOPE[st][useLine],
    ...windowStatement(),
  };
}

/**
 * omahaBetReadIsModeSplit's ONE RULE for every bettor: q0 exactly while the read is 'population'; otherwise the mean
 * of the signals present: the SHOWN signal of CR2 (his shown non-value share against the same-mode persons', shrunk,
 * at least OMAHA_BET_READ_MIN_SHOWN shown and OMAHA_BET_READ_POP_MIN_SHOWN for the population) and the CALIBRATED
 * FREQUENCY signal q0 + slope x (fHim / fPop - 1) (fHim shrunk toward fPop by priorSeen), clamped.
 */
export function omahaBetReadModeBluffShare(
  q0: number,
  read: OmahaBetRead,
  params: Readonly<OmahaBetReadParams> = OMAHA_BET_READ_DEFAULT_PARAMS
): number {
  if (!(q0 > 0) || !(q0 < 1) || read.source !== 'person') return q0;
  const qs: number[] = [];
  if (read.shown >= params.minShown - 1e-9 && read.popShown >= OMAHA_BET_READ_POP_MIN_SHOWN) {
    const sPop = Math.max(0.02, Math.min(0.98, (read.popShown - read.popValue) / read.popShown));
    const sHim =
      (sPop * params.priorShown + (read.shown - read.value)) / (params.priorShown + read.shown);
    qs.push((q0 * sHim) / sPop);
  }
  const beta = Number.isFinite(read.beta) ? (read.beta as number) : 0;
  if (beta !== 0 && read.popSeen > 0 && read.popBets > 0) {
    const fPop = read.popBets / read.popSeen;
    const fHim = (fPop * params.priorSeen + read.bets) / (params.priorSeen + read.seen);
    if (fPop > 0) qs.push(q0 + beta * (fHim / fPop - 1));
  }
  if (qs.length === 0) return q0;
  const q = qs.reduce((a, b) => a + b, 0) / qs.length;
  return Math.max(OMAHA_BET_READ_Q_MIN, Math.min(OMAHA_BET_READ_Q_MAX, q));
}

/** The factor a consumer applies to its population prior (exactly 1 when the read does not act). */
export function omahaBetReadRatio(q0: number, read: OmahaBetRead | null | undefined): number {
  if (!(q0 > 0) || !read || read.source !== 'person') return 1;
  return omahaBetReadBluffShare(q0, read) / q0;
}

/** TEST AND REPLAY SEAM: forget everything (a replay rebuilds from the hands before each decision). */
export function omahaBetReadReset(): void {
  longLayer = null;
  activeLong = null;
  recordRows = null;
  activeRecency = false;
  activeRecencyAtMs = 0;
  recencyRowsBlended = 0;
  omahaRecordOwnCellReadPending = false;
  rows.clear();
  fastRows.clear();
  handsSeen.clear();
  mePerson.clear();
  betReadEpoch++;
}

/** Diagnostics: how many rows are held. */
export function omahaBetReadRowCount(): number {
  return rows.size;
}

/**
 * Whether the wager on `street` by `seat` is his second or later barrel: he made the first bet (bet, or all-in
 * into no bet) of the previous postflop street. Public action log only.
 */
export function omahaBetReadIsLaterBarrel(
  history:
    | ReadonlyArray<{ stage?: string; seat?: number; action?: string; amount?: number }>
    | undefined,
  street: string,
  seat: number
): boolean {
  const prev = street === 'river' ? 'turn' : street === 'turn' ? 'flop' : null;
  if (!prev || !Array.isArray(history)) return false;
  for (const a of history) {
    if (a?.stage !== prev) continue;
    if (
      (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') &&
      Number(a.amount) > 0
    )
      return a.seat === seat && a.action !== 'raise';
  }
  return false;
}

/**
 * THE KEY OF HIS OWN RECORD (HorseRecordKey): the learner cell of this game, street, line and size (the learner's size
 * band), pot-blind and field-pooled as the learner keeps it, his hidden bets counted or not. Null outside PLO4 / PLO5,
 * off the flop / turn / river, or for a size that is not a number. Every reader of his record builds its key here.
 */
export function omahaOwnRecordKeyOf(p: {
  game: string;
  street: string;
  size: PotFraction;
  line: OmahaRecordLine;
  /** omahaPeoplePriorCountsHiddenBets: his hidden bets count as shown not-value bets (in the record's unit) */
  countsHidden: boolean;
}): RecordKey | null {
  const v = String(p.game ?? '').toLowerCase();
  if (!OMAHA_BET_READ_VARIANTS.has(v) || !Number.isFinite(p.size)) return null;
  if (p.street !== 'flop' && p.street !== 'turn' && p.street !== 'river') return null;
  return cellKeyOf(
    v,
    p.street,
    p.line,
    omahaBetReadBucketOf(p.size),
    p.countsHidden ? 'shownAndHidden' : 'shown'
  );
}

/** One turn/river first-bet cell of a bettor read twice: the row every price reads, and the recent layer. */
export interface OmahaOwnRecentCell {
  readonly street: 'turn' | 'river';
  readonly bucket: OmahaBetReadBucket;
  /** his shown bets of the cell and how many were value, in the row every price reads (the 72-hour row, or his one
   *  record's row when the one record is installed) */
  readonly full: { readonly shown: number; readonly value: number };
  /** the same cell in the recent layer (fastRows), aged to the decision's own time */
  readonly recent: { readonly shown: number; readonly value: number };
}

/**
 * HIS RECENT RECORD BESIDE HIS WHOLE RECORD (omahaFacingBetOwnRecordPricesBothWays, default OFF; the ONE accessor that
 * option reads): his first-bet cells on the turn and river (every first bet of the street, three sizes, shown bets
 * only), each from the row every price reads (recordOrStoreRow: the one record's row when installed) and from the
 * recent layer this store already keeps (fastRows), aged by the layer's own half-life to `decisionAtMs` (the hand's
 * own time; 0: not aged). No new store, no clock, no identity. Null with no user, another game or no row. Pure read.
 */
export function omahaOwnRecentRecordOf(
  userId: string | null | undefined,
  game: string,
  decisionAtMs = 0
): OmahaOwnRecentCell[] | null {
  const v = String(game ?? '').toLowerCase();
  if (!userId || !OMAHA_BET_READ_VARIANTS.has(v)) return null;
  const rk = rowKey(userId, v);
  const me = recordOrStoreRow(rk);
  if (!me) return null;
  const fme = fastRows.get(rk);
  const out: OmahaOwnRecentCell[] = [];
  for (const st of ['turn', 'river'] as const) {
    const last = fme?.lastAtMs?.[st] ?? 0;
    const rd =
      fme && decisionAtMs > 0 && last > 0 && decisionAtMs > last
        ? omahaFastTimeDecay(decisionAtMs - last)
        : 1;
    for (const bk of OMAHA_BET_READ_BUCKETS) {
      noteRecordRead(cellKeyOf(v, st, 'any', bk, 'shown'));
      const c = familyOf(me, 'any')[st][bk];
      const f = fme ? familyOf(fme, 'any')[st][bk] : null;
      out.push({
        street: st,
        bucket: bk,
        full: { shown: c.shown, value: c.value },
        recent: { shown: f ? f.shown * rd : 0, value: f ? f.value * rd : 0 },
      });
    }
  }
  return out;
}

/** Append one shown bet to a fast row's count-based layer in hand-time order, keeping the newest OMAHA_OWN_SHOWN_RING. */
function omahaOwnShownRingAdd(fr: Row, bet: OmahaOwnShownBet): void {
  const ring = (fr.shownRing ??= []);
  let i = ring.length;
  if (bet.atMs > 0) while (i > 0 && ring[i - 1]!.atMs > bet.atMs) i--;
  ring.splice(i, 0, bet);
  if (ring.length > OMAHA_OWN_SHOWN_RING) ring.splice(0, ring.length - OMAHA_OWN_SHOWN_RING);
}

/** His whole turn/river first-bet record beside his last shown bets (omahaFacingBetOwnRecordPosteriorPrices). */
export interface OmahaOwnShownRecord {
  /** his shown turn/river first bets by street and size, and how many were value, in the row every price reads (the
   *  72-hour row, or his one record's row when the one record is installed) */
  readonly full: ReadonlyArray<{
    readonly street: 'turn' | 'river';
    readonly bucket: OmahaBetReadBucket;
    readonly shown: number;
    readonly value: number;
  }>;
  /** his last OMAHA_OWN_SHOWN_RING shown turn/river first bets, oldest first */
  readonly ring: readonly OmahaOwnShownBet[];
}

/**
 * HIS LAST SHOWN BETS BESIDE HIS WHOLE RECORD (omahaFacingBetOwnRecordPosteriorPrices, default OFF; the ONE accessor
 * that option reads): the first-bet cells on the turn and river of the row every price reads (recordOrStoreRow) and
 * the count-based layer this store keeps in his fast row. No clock, no identity. Null with no user, another game or
 * no row. Pure read.
 */
export function omahaOwnShownRecordOf(
  userId: string | null | undefined,
  game: string
): OmahaOwnShownRecord | null {
  const v = String(game ?? '').toLowerCase();
  if (!userId || !OMAHA_BET_READ_VARIANTS.has(v)) return null;
  const rk = rowKey(userId, v);
  const me = recordOrStoreRow(rk);
  if (!me) return null;
  const full: Array<OmahaOwnShownRecord['full'][number]> = [];
  for (const st of ['turn', 'river'] as const)
    for (const bk of OMAHA_BET_READ_BUCKETS) {
      noteRecordRead(cellKeyOf(v, st, 'any', bk, 'shown'));
      const c = familyOf(me, 'any')[st][bk];
      full.push({ street: st, bucket: bk, shown: c.shown, value: c.value });
    }
  return { full, ring: fastRows.get(rk)?.shownRing?.slice() ?? [] };
}

/**
 * GRADING / TEST SEAM (no production caller): a bettor's count-based layer set outright in the INSTALLED store (the
 * row every price reads is left as it is; seed it with omahaOwnRecentRecordSeed).
 */
export function omahaOwnShownRingSeed(
  userId: string,
  game: string,
  ring: readonly OmahaOwnShownBet[]
): void {
  const fr = fastRowOf(rowKey(userId, String(game).toLowerCase()));
  fr.shownRing = [];
  for (const b of ring) omahaOwnShownRingAdd(fr, b);
  betReadEpoch++;
}

/**
 * GRADING / TEST SEAM (no production caller): a bettor's turn/river first-bet cells set outright in the INSTALLED
 * store, the row every price reads and the recent layer (aged no further when read: no hand time is set).
 */
export function omahaOwnRecentRecordSeed(
  userId: string,
  game: string,
  cells: readonly OmahaOwnRecentCell[]
): void {
  const rk = rowKey(userId, String(game).toLowerCase());
  const me = rowOf(rk);
  const fme = fastRowOf(rk);
  for (const c of cells) {
    const full = familyOf(me, 'any')[c.street][c.bucket];
    full.bets = full.shown = c.full.shown;
    full.value = c.full.value;
    const rec = familyOf(fme, 'any')[c.street][c.bucket];
    rec.bets = rec.shown = c.recent.shown;
    rec.value = c.recent.value;
  }
  betReadEpoch++;
}

const RECORD_HIDDEN_INCLUDED = Symbol('omahaRecordHiddenIncluded');

/** Whether a record returned by omahaOwnRecordOf actually included hidden/mucked bets (non-enumerable tag). */
export function omahaOwnRecordIncludedHidden(rec: object | null | undefined): boolean {
  return Boolean(rec && (rec as Record<symbol, unknown>)[RECORD_HIDDEN_INCLUDED] === true);
}

/**
 * HIS OWN RECORD by its key (omahaOwnRecordKeyOf): his shown bets of the cell and how many were value (his hidden bets
 * added to the shown when the key counts them), carrying the key. Null with no key, no user or no row. Pure read.
 */
export function omahaOwnRecordOf(
  userId: string | null | undefined,
  key: RecordKey | null,
  /** omahaRecordReadsItsOwnCell (default off): carry people's share in this record's own cell (ownReference) */
  ownCell = false
): KeyedRecord<{ shown: number; value: number; window?: OpponentRecordWindow }> | null {
  if (!userId || !key || key.store !== 'omahaBetRead') return null;
  const line = key.line;
  if (line !== 'any' && line !== 'barrel' && line !== 'checked') return null;
  noteRecordRead(key);
  const rk = rowKey(userId, key.game);
  const me = recordOrStoreRow(rk);
  if (!me) return null;
  const countsHidden = key.counts === 'shownAndHidden';
  const c = familyOf(me, line)[key.street][key.band as OmahaBetReadBucket];
  // THE ONE OPPONENT RECORD: the store's population holds what THIS store learned of him, so leave-one-out subtracts ownRow
  const ownRow = recordRows ? rowGet(rk) : me;
  const ownC = recordRows
    ? ownRow
      ? familyOf(ownRow, line)[key.street][key.band as OmahaBetReadBucket]
      : cell0()
    : c;
  const fullShown = c.shown + (countsHidden ? c.hidden : 0);
  const fullValue = c.value;
  const baseRec = keyedRecord(
    {
      shown: fullShown,
      value: fullValue,
      ...windowStatement(),
    },
    key
  );
  let rec = baseRec;
  let fastHidden = 0;
  let riverPoolHidden = 0;
  if (activeRecency) {
    const fme = fastRows.get(rk);
    if (fme) {
      const readDecayOf = (st: OmahaBetReadStreet): number => {
        if (!(activeRecencyAtMs > 0)) return 1;
        const last = fme.lastAtMs?.[st] ?? 0;
        return last > 0 && activeRecencyAtMs > last
          ? omahaFastTimeDecay(activeRecencyAtMs - last)
          : 1;
      };
      // O(1) pooled 3x3 cross-street summary for regime-shift detection.
      // Street-scope hidden counting so a river mucked-bets read never pulls flop/turn hidden bets into river
      // pooledZ2 (leaving river decisions byte-identical when a bettor has 0 mucked river bets), and a flop/turn
      // hidden read never pulls un-opted-in river mucked bets.
      let fullPoolSeen = 0,
        fullPoolBets = 0,
        fullPoolShown = 0,
        fullPoolVal = 0;
      let fastPoolSeen = 0,
        fastPoolBets = 0,
        fastPoolShown = 0,
        fastPoolVal = 0;
      const fullAny = familyOf(me, 'any');
      const fastAny = familyOf(fme, 'any');
      for (const st of OMAHA_BET_READ_STREETS) {
        const rd = readDecayOf(st);
        const usePoolHidden =
          countsHidden && (key.street === 'river' ? st === 'river' : st !== 'river');
        fullPoolSeen += seenAt(me, 'any')[st];
        fastPoolSeen += seenAt(fme, 'any')[st] * rd;
        for (const bk of OMAHA_BET_READ_BUCKETS) {
          const mc = fullAny[st][bk];
          const fmc = fastAny[st][bk];
          fullPoolBets += mc.bets;
          fullPoolShown += mc.shown + (usePoolHidden ? mc.hidden : 0);
          fullPoolVal += mc.value;
          fastPoolBets += fmc.bets * rd;
          fastPoolShown += (fmc.shown + (usePoolHidden ? fmc.hidden : 0)) * rd;
          fastPoolVal += fmc.value * rd;
          if (usePoolHidden && st === 'river') {
            riverPoolHidden += mc.hidden + fmc.hidden * rd;
          }
        }
      }
      const pooledZ2 = omahaPooledShiftZ2(
        { seen: fullPoolSeen, bets: fullPoolBets, shown: fullPoolShown, value: fullPoolVal },
        { seen: fastPoolSeen, bets: fastPoolBets, shown: fastPoolShown, value: fastPoolVal }
      );
      const st = key.street;
      const bk = key.band as OmahaBetReadBucket;
      const rd = readDecayOf(st);
      const fc = familyOf(fme, line)[st][bk];
      if (countsHidden) fastHidden = fc.hidden * rd;
      const blended = omahaBlendRecencyCell(
        { shown: fullShown, value: fullValue },
        {
          shown: (fc.shown + (countsHidden ? fc.hidden : 0)) * rd,
          value: fc.value * rd,
        },
        { bucket: bk, pooledZ2 }
      );

      // Fold-spiral breaker: detect uncontested bet surge on this street & line from public bet frequencies
      const fastSeenLine = seenAt(fme, line)[st] * rd;
      const fastFamSt = familyOf(fme, line)[st];
      const fastStreetBets = (fastFamSt.small.bets + fastFamSt.mid.bets + fastFamSt.big.bets) * rd;
      const fullSeenLine = seenAt(me, line)[st];
      const fullFamSt = familyOf(me, line)[st];
      const fullStreetBets = fullFamSt.small.bets + fullFamSt.mid.bets + fullFamSt.big.bets;
      const oldSeenLine = Math.max(0, fullSeenLine - fastSeenLine);
      const oldStreetBets = Math.max(0, fullStreetBets - fastStreetBets);
      let refSeen = 0;
      let refStreetBets = 0;
      let popValShare = 0.55;
      const pop = rowGet(`*|${key.game}`);
      const isMePerson = inPopulation(rk);
      if (pop) {
        const popFamSt = familyOf(pop, line)[st];
        const popBk = popFamSt[bk];
        const ownShownBk = ownC.shown + (countsHidden ? ownC.hidden : 0);
        const popShownBk = Math.max(
          0,
          popBk.shown + (countsHidden ? popBk.hidden : 0) - (isMePerson ? ownShownBk : 0)
        );
        const popValBk = Math.max(
          0,
          Math.min(popShownBk, popBk.value - (isMePerson ? ownC.value : 0))
        );
        if (popShownBk >= 5) {
          popValShare = Math.max(0.15, Math.min(0.85, popValBk / popShownBk));
        }
      }
      if (oldSeenLine >= 15) {
        refSeen = oldSeenLine;
        refStreetBets = oldStreetBets;
      } else if (pop) {
        const ownSeenLine = recordRows ? (ownRow ? seenAt(ownRow, line)[st] : 0) : fullSeenLine;
        const ownFamSt = recordRows && ownRow ? familyOf(ownRow, line)[st] : null;
        const ownStreetBets = recordRows
          ? ownFamSt
            ? ownFamSt.small.bets + ownFamSt.mid.bets + ownFamSt.big.bets
            : 0
          : fullStreetBets;
        const popSeenLine = Math.max(0, seenAt(pop, line)[st] - (isMePerson ? ownSeenLine : 0));
        const popFamSt = familyOf(pop, line)[st];
        const popBetsLine = Math.max(
          0,
          popFamSt.small.bets +
            popFamSt.mid.bets +
            popFamSt.big.bets -
            (isMePerson ? ownStreetBets : 0)
        );
        if (popSeenLine >= 30) {
          refSeen = popSeenLine;
          refStreetBets = popBetsLine;
        }
      }
      const unshownFastBets = Math.max(0, fc.bets - (fc.shown + fc.hidden)) * rd;
      const spiral = omahaFoldSpiralPseudoNonValue({
        fastSeen: fastSeenLine,
        fastStreetBets,
        refSeen,
        refStreetBets,
        unshownFastBets,
      });

      if (blended.blended || spiral.pseudoNonValue > 0) {
        recencyRowsBlended++;
        const baseShown = blended.blended ? blended.shown : fullShown;
        const baseValue = blended.blended ? blended.value : fullValue;
        // When an opponent has very few or zero shown bets (`baseShown < 2`), include BOTH baseline value and
        // baseline non-value mass (`impliedBaseTotal`) alongside `spiral.pseudoNonValue` so the synthetic cell
        // has value share `(1 - excessFrac) * popValShare < popValShare` for every `excessFrac > 0`, and cap
        // total synthetic mass at `OMAHA_RECENCY_SPIRAL_MAX_PSEUDO`.
        const baseBlend = baseShown < 2 ? (2 - baseShown) / 2 : 0;
        const impliedBaseTotal =
          spiral.pseudoNonValue > 0 && baseBlend > 0 && spiral.excessFrac > 1e-6
            ? spiral.pseudoNonValue * ((1 - spiral.excessFrac) / spiral.excessFrac) * baseBlend
            : 0;
        const rawSyn = spiral.pseudoNonValue + impliedBaseTotal;
        const synScale =
          rawSyn > OMAHA_RECENCY_SPIRAL_MAX_PSEUDO ? OMAHA_RECENCY_SPIRAL_MAX_PSEUDO / rawSyn : 1;
        const outShown = baseShown + rawSyn * synScale;
        const outValue = baseValue + impliedBaseTotal * popValShare * synScale;
        rec = keyedRecord(
          {
            shown: outShown,
            value: Math.min(outShown, outValue),
            ...windowStatement(),
          },
          key
        );
      }
    }
  }
  if (
    countsHidden &&
    (c.hidden > 0 ||
      fastHidden > 0 ||
      (key.street === 'river' && riverPoolHidden > 0 && rec !== baseRec))
  ) {
    Object.defineProperty(rec, RECORD_HIDDEN_INCLUDED, {
      value: true,
      enumerable: false,
      writable: false,
    });
  }
  if (!ownCell) return rec;
  // omahaRecordReadsItsOwnCell: people's not-value share in THIS cell (the population row: every person but him, the
  // same game, line, band and hidden counting); null below OMAHA_BET_READ_POP_MIN_SHOWN shown bets (then no record is
  // compared at all: a record is never read against a reference of another cell)
  const pop = rowGet(`*|${key.game}`);
  const pc = pop ? familyOf(pop, line)[key.street][key.band as OmahaBetReadBucket] : cell0();
  const inPop = inPopulation(rowKey(userId, key.game));
  const hid = key.counts === 'shownAndHidden';
  const sh = Math.max(
    0,
    pc.shown + (hid ? pc.hidden : 0) - (inPop ? ownC.shown + (hid ? ownC.hidden : 0) : 0)
  );
  const val = Math.max(0, Math.min(sh, pc.value - (inPop ? ownC.value : 0)));
  const nt = sh >= OMAHA_BET_READ_POP_MIN_SHOWN ? 1 - val / sh : null;
  const ownRefVal = nt !== null && nt > 0 && nt < 1 ? nt : null;
  if (rec.shown > 0 && ownRefVal !== null) omahaRecordOwnCellReadPending = true;
  return withOwnReference(rec, {
    value: ownRefVal,
    key: peopleKeyOfRecordKey(key),
  });
}

/**
 * omahaRecordReadsItsOwnCell PER-HAND RECEIPT (PLO-OWNER lead-14 worker OWNCELL 2026-12-03, measurement only): set when a
 * price of the decision read a bettor's record through the option (omahaOwnRecordOf with ownCell: the record's own cell,
 * the learner's barrel and hidden-counting key, and people's share in that cell). Every change the option makes flows
 * through such a read, so HorseLogic names the decision it left (omaha_record_own_cell_decided, before none: the
 * option is an input of every record comparison of the decision and its off answer is not computed). Taken (and
 * cleared) by HorseLogic at each decide; no decision reads it.
 */
let omahaRecordOwnCellReadPending = false;
/** Whether a price read a record through omahaRecordReadsItsOwnCell since the last take; clears it. */
export function takeOmahaRecordOwnCellRead(): boolean {
  const read = omahaRecordOwnCellReadPending;
  omahaRecordOwnCellReadPending = false;
  return read;
}

/**
 * omahaFacingBetRangeIsMeasuredByLine (PLO-OWNER lead-6 2026-11-24): his OWN shown record of the first bet of this
 * street and size. A test seam kept for the laws: engine source reads through omahaOwnRecordKeyOf + omahaOwnRecordOf
 * (aRecordReadOrWriteUsesTheSharedKey). `laterBarrel` reads the barrel cells.
 */
export function omahaBetReadOwnCellOf(
  userId: string | null | undefined,
  variant: string,
  street: string,
  potFrac: number,
  laterBarrel: boolean,
  countHidden = false
): { shown: number; value: number; window?: OpponentRecordWindow } | null {
  if (!userId) return null;
  return omahaOwnRecordOf(
    userId,
    omahaOwnRecordKeyOf({
      game: variant,
      street,
      size: potFrac as PotFraction,
      line: laterBarrel ? 'barrel' : 'any',
      countsHidden: countHidden,
    })
  );
}

/**
 * omahaTurnCheckedFlopRecordIsLineCell (PLO-OWNER lead-11 lane TURN 2026-11-29): his OWN first bets made after a street
 * that checked through, in the same unit as omahaBetReadOwnCellOf. A test seam kept for the laws (as above).
 */
export function omahaBetReadOwnCheckedCellOf(
  userId: string | null | undefined,
  variant: string,
  street: string,
  potFrac: number,
  countHidden = false
): { shown: number; value: number; window?: OpponentRecordWindow } | null {
  if (!userId) return null;
  return omahaOwnRecordOf(
    userId,
    omahaOwnRecordKeyOf({
      game: variant,
      street,
      size: potFrac as PotFraction,
      line: 'checked',
      countsHidden: countHidden,
    })
  );
}
