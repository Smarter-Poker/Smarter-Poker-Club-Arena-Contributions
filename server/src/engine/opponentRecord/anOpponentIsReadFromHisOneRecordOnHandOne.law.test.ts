/**
 * LAW (opponentRecordIsOnePerPlayer, stage 2 S2-1): with the option on, a known player is read from his ONE record on
 * his first hand at a new size, speed or game: the exploit read engages on his record, the PLO maniac presumption
 * never stands in for it, and no hand-count gate withholds it. Off, the read is exactly main's. A player with no
 * record is read as people (never presumed). Cost below 3x (measureRelativeCost, same process).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HorseMind } from '../HorseMind.js';
import { maniacRaiseWidth, type OpponentExploitRead } from '../HorseOpponentExploit.js';
import { measureRelativeCost } from '../../testing/relativeCost.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  emptyRecordSections,
  type OpponentRecordSections,
  type RecordContext,
} from './OpponentRecordSections.js';
import {
  opponentRecordRead,
  recordPopulationRate,
  type RecordReadContext,
} from './OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from './OpponentRecordConstants.js';
import { clearDecisionRecord, installDecisionRecord } from './OpponentRecordDecision.js';

const MANIAC = '50000000-0000-4000-8000-0000000000b1';
const STRANGER = '50000000-0000-4000-8000-0000000000b2';
const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);
function record(
  ctx: RecordContext,
  hands: number,
  pfrShare: number,
  t0 = 1e9
): OpponentRecordSections {
  const s = emptyRecordSections();
  for (let i = 0; i < hands; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    inc[idx('hands')] = 1;
    inc[idx('vpip')] = 1;
    inc[idx('rfiOpp')] = 1;
    if (i % 10 < pfrShare * 10) {
      inc[idx('pfr')] = 1;
      inc[idx('rfi')] = 1;
    }
    applyRecordHand(s, ctx, t0 + i, (t0 + i).toString(16).padStart(12, '0'), inc);
  }
  return s;
}
function install(
  rows: Partial<Record<'plo4' | 'plo5' | 'nlh', OpponentRecordSections>>,
  ctx: RecordReadContext
) {
  installDecisionRecord({
    v: 1,
    ctx,
    constants: OPPONENT_RECORD_CONSTANTS.version,
    opponents: {
      [MANIAC]: opponentRecordRead(rows, ctx, OPPONENT_RECORD_CONSTANTS),
      [STRANGER]: null,
    },
  });
}
function readFor(
  scope: string,
  variant: string,
  on: boolean,
  user: string,
  extra = {}
): OpponentExploitRead | null {
  HorseMind.setDecisionScope(scope as never, variant, 'cash');
  HorseMind.setDecisionReadOptions({
    ...(on ? { opponentRecordIsOnePerPlayer: true } : {}),
    ...extra,
  });
  const r = HorseMind.opponentRead(user);
  HorseMind.setDecisionScope(null);
  return r;
}
afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  clearDecisionRecord();
});

describe('LAW: a known player is read from his one record on his first hand at any table', () => {
  const plo4FullTable = record({ mode: 'cash', size: 'full', speed: 'table' }, 400, 0.6);
  it('PLO4 heads-up Lightning, a context he never played: read from his full-table record, engaged; off: presumed', () => {
    install(
      { plo4: plo4FullTable },
      { family: 'plo4', mode: 'cash', size: 'hu', speed: 'lightning' }
    );
    const on = readFor('omaha:hu', 'plo4', true, MANIAC);
    expect(on?.presumed === true).toBe(false);
    expect(maniacRaiseWidth(on)).not.toBeNull();
    const off = readFor('omaha:hu', 'plo4', false, MANIAC);
    expect(off?.presumed).toBe(true);
  });
  it('the same record is read at every size of the same game: his evidence carried, never reset to nothing', () => {
    for (const size of ['hu', 'short', 'full'] as const) {
      const ctx = { family: 'plo4', mode: 'cash', size, speed: 'table' } as const;
      install({ plo4: plo4FullTable }, ctx);
      const r = readFor(`omaha:${size}`, 'plo4', true, MANIAC);
      const pop = recordPopulationRate(
        OPPONENT_RECORD_CONSTANTS,
        'pfr',
        'plo4',
        `cash.${size}.table`
      );
      // engaged or not is the size's own envelope's call (heads-up Horses raise far more); the evidence is his
      expect(r?.stats.pfr?.n ?? 0, size).toBeGreaterThan(100);
      expect(r?.stats.pfr?.mean ?? 0, size).toBeGreaterThan(pop);
    }
  });
  it('a player with no record is read as people: no exploit, never presumed', () => {
    install({}, { family: 'plo5', mode: 'cash', size: 'full', speed: 'table' });
    const r = readFor('omaha:full', 'plo5', true, STRANGER);
    expect(r?.presumed === true).toBe(false);
    expect(maniacRaiseWidth(r)).toBeNull();
  });
  it('NLH: the maniac sample gate does not withhold a record read (its uncertainty is in the counts)', () => {
    const nlh = record({ mode: 'cash', size: 'short', speed: 'table' }, 300, 0.7);
    install({ nlh }, { family: 'nlh', mode: 'cash', size: 'hu', speed: 'table' });
    const on = readFor('holdem:hu', 'nlh', true, MANIAC, { holdemManiacSampleGate: true });
    expect(maniacRaiseWidth(on)).not.toBeNull();
  });
  it('source: with the record on, opponentRead returns before the presumption and skips both gates', () => {
    const src = readFileSync(fileURLToPath(new URL('../HorseMind.ts', import.meta.url)), 'utf8');
    const body = src.slice(
      src.indexOf('  static opponentRead(userId: string)'),
      src.indexOf('OMAHA TIGHT OPPONENT')
    );
    expect(body.indexOf('if (oneRecord) return read;')).toBeGreaterThan(0);
    expect(body.indexOf('if (oneRecord) return read;')).toBeLessThan(
      body.indexOf('presumedAggressorRead(')
    );
    expect(body).toMatch(
      /!oneRecord &&\s*\n\s*this\.decisionReadOptions\.holdemManiacSampleGate === true/
    );
    expect(body).toMatch(
      /!oneRecord &&\s*\n\s*this\.decisionReadOptions\.holdemManiacShortHandedReach === true/
    );
    // the wager-frequency option's maniac shrinkage is a third gate: the one record skips it too
    expect(body).toMatch(
      /!oneRecord &&\s*\n\s*this\.decisionReadOptions\.opponentWagerFrequencyPricesTheCall === true/
    );
  });
  it('cost: a record read is below 3x the read it replaces', () => {
    install(
      { plo4: plo4FullTable },
      { family: 'plo4', mode: 'cash', size: 'full', speed: 'table' }
    );
    const cost = measureRelativeCost(
      () => {
        for (let i = 0; i < 400; i++) readFor('omaha:full', 'plo4', true, MANIAC);
      },
      () => {
        for (let i = 0; i < 400; i++) readFor('omaha:full', 'plo4', false, MANIAC);
      },
      { warmupRounds: 3, rounds: 15 }
    );
    expect(cost.ratio).toBeLessThan(3);
  });
});
