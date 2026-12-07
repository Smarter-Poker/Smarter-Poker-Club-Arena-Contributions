/**
 * Shared fixture access for the omahaRecordReadsItsOwnCell laws (aRecordOwnCell.fixture.json.gz): the real decisions
 * of the record key fixture (PLO4 / PLO5 people-present, facing a wager, 2026-11-29..12-01) and the FULL people export
 * of 2026-11-10..11-28 (the own-cell reference is the population row of the record's cell, so it needs every person).
 * The production bet-read learner is fed every day; the engine decides each node with opponent memory on.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  actionKind,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import {
  AsOfBetRead,
  armDecisionOpts,
  type SwitchRow,
} from '../benchmark/MemoryOnRealNodeReplay.js';
import {
  AsOfOpponentMemory,
  replayAtWithMemory,
  withSeatIds,
} from '../benchmark/ReplayOpponentMemory.js';

interface Fixture {
  job: {
    hands: Array<{
      hand: ExtractedHand;
      nodes: Array<{ ord: number; seat: number; street: string }>;
    }>;
  };
  betread: Array<{ day: string; hands: never[] }>;
  switch: SwitchRow[];
}
export const OWN_CELL_FIXTURE = JSON.parse(
  gunzipSync(readFileSync(join(__dirname, 'aRecordOwnCell.fixture.json.gz'))).toString('utf8')
) as Fixture;

/** The record options that are off in production, on together (every record reader runs). */
export const RECORD_OPTIONS_ON = [
  'omahaTurnBetPriorIsPotTypeSplit',
  'omahaReraisedFlopFoldIsPriced',
  'omahaTurnCheckedFlopRecordIsLineCell',
  'omahaHiddenBetsArePricedAsGiveUps',
  'omahaRiverCheckedTurnBetReadsHisLineFrequency',
  'omahaFlopRealizationIsPriced',
  'omahaFacingBetRangeIsMeasuredByLine',
  'omahaGiveUpPricedTurnCallIsAtIndifference',
];
export const OWN_CELL_ARMS = {
  served: [] as string[],
  servedOwn: ['omahaRecordReadsItsOwnCell'],
  records: RECORD_OPTIONS_ON,
  recordsOwn: [...RECORD_OPTIONS_ON, 'omahaRecordReadsItsOwnCell'],
};
export type OwnCellArm = keyof typeof OWN_CELL_ARMS;

export interface OwnCellNode {
  hand: ExtractedHand;
  node: ComplaintAction;
  st: ReturnType<typeof stateAt>;
}
let learned = false;
/** Every fixture node with its state; the learner is fed every people-export day once (records are as full as the
 *  fixture can make them). */
export function ownCellNodes(): OwnCellNode[] {
  if (!learned) {
    new AsOfBetRead(
      OWN_CELL_FIXTURE.betread.map((d) => ({
        dayMs: Date.parse(`${d.day}T00:00:00Z`),
        hands: d.hands,
      }))
    ).learnThrough(Number.MAX_SAFE_INTEGER);
    learned = true;
  }
  const out: OwnCellNode[] = [];
  for (const it of OWN_CELL_FIXTURE.job.hands)
    for (const n of it.nodes) {
      const node = it.hand.actions.find((a) => a.ord === n.ord);
      if (node) out.push({ hand: it.hand, node, st: withSeatIds(stateAt(it.hand, node), it.hand) });
    }
  return out;
}

const memory = new AsOfOpponentMemory([]);
const optsOf = armDecisionOpts(OWN_CELL_FIXTURE.switch, OWN_CELL_ARMS);
/** The engine decide at a node on one arm: the majority action kind over the seeds, and the receipts that fired. */
export function ownCellDecide(
  n: OwnCellNode,
  arm: OwnCellArm,
  seeds: readonly number[] = [1, 7, 42]
): { kind: string; receipts: string[] } {
  const prof = replayProfiles(n.st.pn.mode).find((p) => p.live)!;
  const r = replayAtWithMemory(
    memory,
    n.st,
    prof,
    seeds,
    optsOf(arm === 'served' ? 'off' : arm, n.node.userId ?? '')
  );
  const kind =
    Object.entries(r.kinds).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? '';
  return { kind, receipts: Object.keys(r.receipts) };
}
export { actionKind };
