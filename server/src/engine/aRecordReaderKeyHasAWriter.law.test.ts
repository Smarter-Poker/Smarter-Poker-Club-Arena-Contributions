/**
 * THE RECORD KEY LAW, runtime half (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "The Record Key Class Of Bug").
 *
 * Real PLO4 / PLO5 people-present decisions facing a wager (2026-11-29 to 12-01, where the served build or a record
 * option reads a bettor's own record) are replayed through the engine with the production bet-read learner fed the
 * people export of the days before (fixture aRecordReaderKeyHasAWriter.fixture.json.gz: public actions, cards a
 * player showed at showdown, the deciding Horse's own cards only), under a record census (HorseRecordKey):
 *   1. every record that reaches a comparison carries the key it was read with (no bare count pair);
 *   2. every record key a reader reads is one the learner writes (line, street and hidden counting);
 *   3. every comparison either agrees on every dimension or is a KNOWN live mismatch, and every known mismatch still
 *      occurs (the list only shrinks: a fix removes its entry, a new comparison is written in its reference's key).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { ExtractedHand } from './HorseComplaintReplay.js';
import {
  AsOfBetRead,
  replayJob,
  type ReplayJob,
  type SwitchRow,
} from '../benchmark/MemoryOnRealNodeReplay.js';
import { AsOfOpponentMemory } from '../benchmark/ReplayOpponentMemory.js';
import {
  KNOWN_RECORD_KEY_MISMATCHES,
  recordKeyDifferences,
  withRecordCensus,
  type RecordCensus,
} from './HorseRecordKey.js';

interface Fixture {
  job: ReplayJob;
  betread: Array<{ day: string; hands: never[] }>;
  switch: SwitchRow[];
}
const FX = JSON.parse(
  gunzipSync(readFileSync(join(__dirname, 'aRecordReaderKeyHasAWriter.fixture.json.gz'))).toString(
    'utf8'
  )
) as Fixture;

/** The record options that are off in production, on together in the census arm (every record reader runs). */
export const RECORD_OPTIONS_ARM = [
  'omahaTurnBetPriorIsPotTypeSplit',
  'omahaReraisedFlopFoldIsPriced',
  'omahaTurnCheckedFlopRecordIsLineCell',
  'omahaHiddenBetsArePricedAsGiveUps',
  'omahaRiverCheckedTurnBetReadsHisLineFrequency',
  'omahaFlopRealizationIsPriced',
  'omahaFacingBetRangeIsMeasuredByLine',
  'omahaGiveUpPricedTurnCallIsAtIndifference',
];

let memo: RecordCensus | null = null;
export function recordCensusOfFixture(): RecordCensus {
  if (memo) return memo;
  const betRead = new AsOfBetRead(
    FX.betread.map((d) => ({ dayMs: Date.parse(`${d.day}T00:00:00Z`), hands: d.hands }))
  );
  const { census } = withRecordCensus(() =>
    replayJob(FX.job as ReplayJob & { hands: Array<{ hand: ExtractedHand }> }, FX.switch, {
      seeds: [1],
      armSpecs: { R: RECORD_OPTIONS_ARM },
      memory: { history: new AsOfOpponentMemory([]), betRead },
      onLine: () => undefined,
    })
  );
  memo = census;
  return census;
}

/** One comparison class: the site, the record's line, and the dimensions on which record and reference differ. */
export function comparisonClasses(c: RecordCensus): string[] {
  const out = new Set<string>();
  for (const x of c.comparisons) {
    if (!x.record) continue;
    out.add(`${x.site}|${x.record.line}|${recordKeyDifferences(x.record, x.reference).join('+')}`);
  }
  return [...out].sort();
}
/** The writer / reader class of a key text: store, line, street and hidden counting (game and band vary by data). */
const classOf = (k: string): string => {
  const [store, , street, line, , , , counts] = k.split('|');
  return `${store}|${street}|${line}|${counts}`;
};

describe('aRecordReaderKeyHasAWriter: every record read has a writer and every comparison is like with like', () => {
  const census = recordCensusOfFixture();

  it('the fixture is real people-present decisions and the census sees records compared', () => {
    expect(FX.job.hands.length).toBeGreaterThanOrEqual(80);
    expect(census.comparisons.length).toBeGreaterThan(50);
    expect(census.written.size).toBeGreaterThan(20);
    const sites = new Set(census.comparisons.map((x) => x.site));
    for (const s of [
      'peoplePrior',
      'turnLinePrior',
      'flopPressureCapRegion',
      'reraisedFlopFold',
      'peoplePriorTurnPot',
    ])
      expect([...sites]).toContain(s);
  });

  it('every record that reaches a comparison carries its key (no record bypasses the constructor)', () => {
    expect(census.comparisons.filter((x) => x.record === null).map((x) => x.site)).toEqual([]);
  });

  it("every reader's key has a writer (line, street and hidden counting the learner writes)", () => {
    const written = new Set([...census.written].map(classOf));
    const orphan = [...census.read].map(classOf).filter((k) => !written.has(k));
    expect([...new Set(orphan)].sort()).toEqual([]);
    // the learner never writes a flop barrel (no first bet before the flop): no reader may read one
    expect([...census.read].filter((k) => /\|flop\|barrel\|/.test(k))).toEqual([]);
  });

  it('every comparison agrees, or is a known live mismatch; every known mismatch still occurs (shrink only)', () => {
    const seen = comparisonClasses(census).filter((c) => !c.endsWith('|'));
    const known = KNOWN_RECORD_KEY_MISMATCHES.map(
      (m) => `${m.site}|${m.line}|${m.differ.join('+')}`
    ).sort();
    expect(seen.filter((c) => !known.includes(c))).toEqual([]);
    expect(known.filter((k) => !seen.includes(k))).toEqual([]);
  });
});
