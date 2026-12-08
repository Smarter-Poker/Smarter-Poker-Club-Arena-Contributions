/**
 * HORSE RECORD KEY: one typed key for an opponent record cell and for the people reference it is compared with.
 *
 * Why (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "The Record Key Class Of Bug"): a bettor's own record (the bet-read
 * learner, HorseOmahaBetRead) is read in one unit and key, and compared with a people share measured in another. That
 * K4 defect happened four times (#12144 the value definition, #12345 the pot type, #12428 the flop line, #12505 the
 * barrel line and the size band), each time found late by a memory-on replay, because no function saw both keys: the
 * record reached the price as a bare count pair ({ shown, value }) and the reference as a bare number.
 *
 * What this module gives:
 *   - branded units (PotFraction, BigBlinds, Chips): a size in one unit cannot be passed where another is expected
 *     (the type test `aRecordKeyRefusesMixedUnits.test.ts` fails to compile if a brand is dropped);
 *   - ONE constructor, recordKeyOf, for every dimension a record or reference cell is keyed by (store, game, street,
 *     line, size band and its band system, pot type, field, hidden counting, value definition). Readers, the writer
 *     and the people references build their keys with it; the brand is not exported, so no other code can make one;
 *   - KeyedRecord / KeyedReference: a record carries the key it was read with, a reference the key it was measured
 *     with, into the one ratio function (HorseOmahaFacingBetPeoplePrior.omahaPeoplePriorRecordRatio);
 *   - a comparison collector that only laws install (production: one null check, no decision reads it).
 *
 * The keys describe what each site reads TODAY, mismatches included: this module changes no decision. A comparison
 * whose keys differ is either fixed by its own option (then it agrees) or listed in KNOWN_RECORD_KEY_MISMATCHES with
 * the finding that owns it; the runtime law fails on any other difference, and on a listed one that no longer occurs
 * (the list only shrinks).
 */

declare const UNIT: unique symbol;
/** A wager over the pot before it (0.75 = three quarters of the pot). */
export type PotFraction = number & { readonly [UNIT]: 'potFraction' };
/** An amount in big blinds. */
export type BigBlinds = number & { readonly [UNIT]: 'bigBlinds' };
/** An amount in table chips. */
export type Chips = number & { readonly [UNIT]: 'chips' };

export const chips = (x: number): Chips => x as Chips;
export const bigBlinds = (x: number): BigBlinds => x as BigBlinds;
/** A ratio already computed as wager over the pot before it (a spot's potFrac): states its unit at the boundary. */
export const potFraction = (x: number): PotFraction => x as PotFraction;
/** The wager as a fraction of the pot before it. */
export function potFractionOf(wager: Chips, potBefore: Chips): PotFraction {
  return ((wager as number) / (potBefore as number)) as PotFraction;
}
/** Chips in big blinds. */
export function bigBlindsOf(amount: Chips, bigBlind: Chips): BigBlinds {
  return ((amount as number) / (bigBlind as number)) as BigBlinds;
}

export type RecordStore =
  /** the bettor's own record (HorseOmahaBetRead) */
  | 'omahaBetRead'
  /** people's measured cells (fit tables of people-only shown hands) */
  | 'people';
export type RecordGame = 'plo4' | 'plo5' | 'any';
export type RecordStreet = 'flop' | 'turn' | 'river';
/**
 * The bettor's line into the street of the bet:
 *   any      every first bet of the street, whatever came before (the learner's `cells`; a line-blind people cell)
 *   barrel   he made the FIRST bet of the street before (the learner's `cells2`)
 *   checked  the street before checked through (the learner's `cellsX`; people's 'x' line)
 *   agg      he made a wager (bet or raise) on the street before (people's 'b' turn line)
 *   other    another player made the wager of the street before (people's 'c' turn line)
 *   led      somebody wagered on the street before (B's line cell 'led': agg and other pooled)
 */
export type RecordLine = 'any' | 'barrel' | 'checked' | 'agg' | 'other' | 'led';
/**
 * The size band system: learner (HorseOmahaBetRead: <= .505, <= .805, above), price (the facing-bet price:
 * < .4, < .7, <= 1.1, above), measured (HorseOmahaMeasuredBettorRange's buckets). One band name means nothing outside
 * its system: a 0.75-pot bet is learner 'mid' and price 'big'.
 */
export type RecordBands = 'learner' | 'price' | 'measured';
export type RecordPot = 'any' | 'limped' | 'single' | 'reraised' | 'notReraised';
export type RecordField = 'any' | 'hu' | 'mw';
export type RecordCounts = 'shown' | 'shownAndHidden';
/**
 * What "value" means in the cell: beats80 (the shown holding beats 80% of holdings: the learner's and the people
 * nonTop20 unit), valueRegion (the price's value region: the balanced share), weak (the measured-range weak class).
 */
export type RecordValue = 'beats80' | 'valueRegion' | 'weak';

declare const KEY: unique symbol;
export interface RecordKey {
  readonly [KEY]: true;
  readonly store: RecordStore;
  readonly game: RecordGame;
  readonly street: RecordStreet;
  readonly line: RecordLine;
  readonly bands: RecordBands;
  readonly band: string;
  readonly pot: RecordPot;
  readonly field: RecordField;
  readonly counts: RecordCounts;
  readonly value: RecordValue;
}
/** The dimensions two keys are compared on (the store differs by design: a record against a people cell). */
export const RECORD_KEY_DIMENSIONS = [
  'game',
  'street',
  'line',
  'bands',
  'band',
  'pot',
  'field',
  'counts',
  'value',
] as const;
export type RecordKeyDimension = (typeof RECORD_KEY_DIMENSIONS)[number];

/** The learner's size band (HorseOmahaBetRead's buckets). */
export function learnerBandOf(size: PotFraction): 'small' | 'mid' | 'big' {
  return size <= 0.505 ? 'small' : size <= 0.805 ? 'mid' : 'big';
}
/** The facing-bet price's size band ('over' reads the 'big' cell). */
export function priceBandOf(size: PotFraction, isRaise = false): string {
  if (isRaise) return 'raise';
  return size < 0.4 ? 'under40' : size < 0.7 ? 'mid' : 'big';
}
export interface RecordKeyParts {
  store: RecordStore;
  game: RecordGame;
  street: RecordStreet;
  line: RecordLine;
  bands: RecordBands;
  /** the band within the system; build it from a PotFraction with learnerBandOf / priceBandOf */
  band: string;
  pot: RecordPot;
  field: RecordField;
  counts: RecordCounts;
  value: RecordValue;
}

/** THE constructor of a record or reference key. Frozen; the brand cannot be made elsewhere. */
export function recordKeyOf(parts: RecordKeyParts): RecordKey {
  return Object.freeze({
    store: parts.store,
    game: parts.game,
    street: parts.street,
    line: parts.line,
    bands: parts.bands,
    band: parts.band,
    pot: parts.pot,
    field: parts.field,
    counts: parts.counts,
    value: parts.value,
  }) as RecordKey;
}

/** The dimensions on which two keys differ (empty: the record is read in the reference's own unit). */
export function recordKeyDifferences(a: RecordKey, b: RecordKey): RecordKeyDimension[] {
  const out: RecordKeyDimension[] = [];
  for (const d of RECORD_KEY_DIMENSIONS) {
    // a band name is compared only inside one band system (a 0.75-pot bet is learner 'mid' and price 'big')
    if (d === 'band' && a.bands !== b.bands) continue;
    if (a[d] !== b[d]) out.push(d);
  }
  return out;
}

/** A canonical string of a key (for law output and the writer census). */
export function recordKeyText(k: RecordKey): string {
  return `${k.store}|${k.game}|${k.street}|${k.line}|${k.bands}:${k.band}|${k.pot}|${k.field}|${k.counts}|${k.value}`;
}

/** A record read with its key. `key` is not enumerable: count-pair comparisons and logs see { shown, value } as before. */
export type KeyedRecord<T extends object = { shown: number; value: number }> = T & {
  readonly key: RecordKey;
};
/** A people reference share (null: not measured) with the key it was measured in. */
export interface KeyedReference {
  readonly value: number | null;
  readonly key: RecordKey;
}

/** Attach the key a record was read with (non-enumerable, so equality and spreads of the counts are unchanged). */
export function keyedRecord<T extends object>(rec: T, key: RecordKey): KeyedRecord<T> {
  Object.defineProperty(rec, 'key', { value: key, enumerable: false, writable: false });
  return rec as KeyedRecord<T>;
}
/**
 * omahaRecordReadsItsOwnCell: the people reference measured in the record's OWN key (the bet-read learner's
 * population row of the same cell: every person but him, the same game, street, line, band and hidden counting).
 * Attached to a record by its reader only while the option is on; the one ratio then reads it instead of the price's
 * reference, so the record is compared like with like. Not enumerable.
 */
export function withOwnReference<T extends object>(rec: T, ref: KeyedReference): T {
  Object.defineProperty(rec, 'ownReference', { value: ref, enumerable: false, writable: false });
  return rec;
}
/** The own-cell reference a record carries (omahaRecordReadsItsOwnCell on), or null. */
export function ownReferenceOf(rec: object | null | undefined): KeyedReference | null {
  const r = rec ? (rec as { ownReference?: unknown }).ownReference : undefined;
  return r && typeof r === 'object' && 'key' in (r as object) ? (r as KeyedReference) : null;
}
/** The people key of a record key: the same cell, measured on people (the reference of the record's own unit). */
export function peopleKeyOfRecordKey(k: RecordKey): RecordKey {
  return recordKeyOf({ ...k, store: 'people' });
}

/** The key a record carries, or null (a record that bypassed the key constructor). */
export function recordKeyOfRecord(rec: object | null | undefined): RecordKey | null {
  const k = rec ? (rec as { key?: unknown }).key : undefined;
  return k && typeof k === 'object' && 'store' in (k as object) ? (k as RecordKey) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// The collector. Only laws install it; production pays one null check per comparison, read, or write.
// ---------------------------------------------------------------------------------------------------------------

export interface RecordComparison {
  /** the comparing site (one name per call of the ratio function) */
  site: RecordComparisonSite;
  /** null: the record reached the comparison without a key (bypassed the constructor) */
  record: RecordKey | null;
  reference: RecordKey;
  /** omahaRecordReadsItsOwnCell: the record carried its own-cell reference */
  own?: boolean;
}
export type RecordComparisonSite =
  | 'peoplePrior'
  | 'peoplePriorTurnPot'
  | 'turnLinePrior'
  | 'flopPeoplePrior'
  | 'flopPressureCapRegion'
  | 'reraisedFlopFold'
  | 'measuredRange';

export interface RecordCensus {
  comparisons: RecordComparison[];
  /** keys the writer filed increments under (no user: the cell's key only) */
  written: Set<string>;
  /** keys readers read */
  read: Set<string>;
}

let census: RecordCensus | null = null;

/** Runs fn with a census installed (laws only); restores the previous state. */
export function withRecordCensus<T>(fn: () => T): { result: T; census: RecordCensus } {
  const prev = census;
  const mine: RecordCensus = { comparisons: [], written: new Set(), read: new Set() };
  census = mine;
  try {
    return { result: fn(), census: mine };
  } finally {
    census = prev;
  }
}
/** Suspends an active census during a telemetry-only counterfactual (production: one null check). */
export function withRecordCensusSuspended<T>(fn: () => T): T {
  if (census === null) return fn();
  const prev = census;
  census = null;
  try {
    return fn();
  } finally {
    census = prev;
  }
}
/** A record compared with a reference (called by the one ratio function). */
export function noteRecordComparison(
  site: RecordComparisonSite,
  record: object | null | undefined,
  reference: RecordKey
): void {
  if (census === null || !record) return;
  census.comparisons.push({
    site,
    record: recordKeyOfRecord(record),
    reference,
    ...(ownReferenceOf(record) !== null ? { own: true } : {}),
  });
}
/** True while a census is installed (the writer builds its keys only then). */
export function recordCensusOn(): boolean {
  return census !== null;
}
export function noteRecordWrite(key: RecordKey): void {
  if (census !== null) census.written.add(recordKeyText(key));
}
export function noteRecordRead(key: RecordKey): void {
  if (census !== null) census.read.add(recordKeyText(key));
}

/**
 * KNOWN LIVE MISMATCHES: comparisons that today read a record against a reference measured in another key. Each is a
 * finding with its own measurement (lane record plo-lead7-01TLQer8/l13-keytype/BUILD.md) and, where real, its own
 * default-OFF fix option. A fix removes its entry; the runtime law fails on a difference not listed here and on an
 * entry that no longer occurs. Never add an entry to make a new comparison pass: a new comparison is written in its
 * reference's own key.
 */
export const KNOWN_RECORD_KEY_MISMATCHES: ReadonlyArray<{
  site: RecordComparisonSite;
  /** the record's line */
  line: RecordLine;
  differ: readonly RecordKeyDimension[];
  finding: string;
}> = [
  // Findings (l13-keytype/BUILD.md; measured on the memory-ON replay of 2026-11-24..12-01, 6,033 decisions):
  // L1 the record's learner size bands against the price's bands; L2 a shown-only record against a hidden-counted
  // reference; L4 a line-blind or barrel record against another line's cell; L5 a field-pooled record against a
  // heads-up or multiway cell; L7 a per-game record against a game-pooled cell; L8 a pot-blind record against a
  // pot-type (or not-re-raised) split cell. L3 (the reader picks the barrel cell for any wager on the street before,
  // the learner files only a first bet there) is chosen before the key is built, so no key difference shows it: it is
  // listed in the record and owned by the fix option.
  { site: 'flopPeoplePrior', line: 'any', differ: ['bands', 'pot', 'field'], finding: 'L1 L5 L8' },
  { site: 'flopPeoplePrior', line: 'any', differ: ['game', 'bands', 'field'], finding: 'L1 L5 L7' },
  {
    site: 'flopPressureCapRegion',
    line: 'any',
    differ: ['bands', 'pot', 'field'],
    finding: 'L1 L5 L8',
  },
  {
    site: 'flopPressureCapRegion',
    line: 'any',
    differ: ['game', 'bands', 'field'],
    finding: 'L1 L5 L7',
  },
  { site: 'measuredRange', line: 'any', differ: ['bands'], finding: 'L1' },
  { site: 'measuredRange', line: 'barrel', differ: ['line', 'bands'], finding: 'L1 L4' },
  { site: 'peoplePriorTurnPot', line: 'any', differ: ['game'], finding: 'L7' },
  { site: 'peoplePrior', line: 'any', differ: ['game', 'bands', 'field'], finding: 'L1 L5 L7' },
  {
    site: 'peoplePrior',
    line: 'any',
    differ: ['line', 'bands', 'pot', 'field'],
    finding: 'L1 L4 L5 L8',
  },
  {
    site: 'peoplePrior',
    line: 'barrel',
    differ: ['game', 'line', 'bands', 'field'],
    finding: 'L1 L4 L5 L7',
  },
  {
    site: 'peoplePrior',
    line: 'barrel',
    differ: ['line', 'bands', 'pot', 'field'],
    finding: 'L1 L4 L5 L8',
  },
  { site: 'peoplePrior', line: 'checked', differ: ['bands', 'pot', 'field'], finding: 'L1 L5 L8' },
  {
    site: 'reraisedFlopFold',
    line: 'any',
    differ: ['game', 'bands', 'field'],
    finding: 'L1 L5 L7',
  },
  {
    site: 'turnLinePrior',
    line: 'any',
    differ: ['game', 'line', 'bands', 'field', 'counts'],
    finding: 'L1 L2 L4 L5 L7',
  },
];
