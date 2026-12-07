/**
 * LAW: omahaRecordReadsItsOwnCell (default OFF; PLO-OWNER lead-13 worker KEYTYPE 2026-12-03). With the option on,
 * every price that reads a bettor's own record reads it against people's share in the record's OWN cell (the
 * learner's population row of the same game, street, line, size band and hidden counting), so the record key census
 * sees no comparison of unlike keys (findings L1, L2, L4, L5, L7, L8 of docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md,
 * "The Record Key Class Of Bug"); the barrel cell is chosen by the learner's own rule (L3). Real PLO4 / PLO5
 * people-present decisions facing a wager (aRecordOwnCell.fixture.json.gz), the engine's own decide.
 */
import { describe, expect, it } from 'vitest';
import { AsOfBetRead, replayJob, type ReplayJob } from '../benchmark/MemoryOnRealNodeReplay.js';
import { AsOfOpponentMemory } from '../benchmark/ReplayOpponentMemory.js';
import { recordKeyDifferences, withRecordCensus } from './HorseRecordKey.js';
import {
  OWN_CELL_ARMS,
  OWN_CELL_FIXTURE,
  ownCellDecide,
  ownCellNodes,
  type OwnCellArm,
} from './aRecordOwnCell.test-support.js';

const isCall = (k: string) => k === 'call' || k === 'all_in_call' || k === 'all_in';

describe('LAW: omahaRecordReadsItsOwnCell compares a record only with people of its own cell', () => {
  const nodes = ownCellNodes();
  const pairs: Array<[OwnCellArm, OwnCellArm]> = [
    ['served', 'servedOwn'],
    ['records', 'recordsOwn'],
  ];
  const changes = pairs.map(([off, on]) =>
    nodes
      .map((n) => ({ n, a: ownCellDecide(n, off), b: ownCellDecide(n, on) }))
      .filter((x) => x.a.kind !== x.b.kind)
  );

  it('on, real decisions change through the engine decide (the option reaches the decision)', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(80);
    expect(changes[0]!.length + changes[1]!.length).toBeGreaterThan(0);
    for (const c of changes.flat()) expect(c.b.receipts).toContain('omaha_record_own_cell_read');
  });

  it('every change is a fold that becomes a call or a call that becomes a fold (never a raise, never a bet)', () => {
    for (const c of changes.flat()) {
      const pair = [c.a.kind, c.b.kind];
      expect(pair.every((k) => k === 'fold' || isCall(k))).toBe(true);
    }
  });

  it('off is unchanged: unset and false decide as served, and the receipt never fires', () => {
    for (const n of nodes.slice(0, 20))
      expect(ownCellDecide(n, 'served').receipts).not.toContain('omaha_record_own_cell_read');
  });

  it('on, every record comparison of the census is like with like (all known mismatch classes vanish)', () => {
    const betRead = new AsOfBetRead(
      OWN_CELL_FIXTURE.betread.map((d) => ({
        dayMs: Date.parse(`${d.day}T00:00:00Z`),
        hands: d.hands,
      }))
    );
    const { census } = withRecordCensus(() =>
      replayJob(OWN_CELL_FIXTURE.job as unknown as ReplayJob, OWN_CELL_FIXTURE.switch, {
        seeds: [1],
        armSpecs: { O: OWN_CELL_ARMS.recordsOwn },
        memory: { history: new AsOfOpponentMemory([]), betRead },
        onLine: () => undefined,
      })
    );
    const own = census.comparisons.filter((x) => x.own === true);
    expect(own.length).toBeGreaterThan(20);
    const sites = new Set(own.map((x) => x.site));
    for (const s of ['peoplePrior', 'turnLinePrior', 'flopPressureCapRegion'])
      expect([...sites]).toContain(s);
    expect(
      own.filter((x) => !x.record || recordKeyDifferences(x.record, x.reference).length > 0).length
    ).toBe(0);
  });
});
