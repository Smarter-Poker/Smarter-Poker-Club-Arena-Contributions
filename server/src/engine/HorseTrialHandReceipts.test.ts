/**
 * THE TRIAL'S PER-DECISION ROWS (2026-12-03, HorseTrialHandReceipts.ts): from_node_chips is the Horses' summed net from
 * the node to the hand's end; only people-present hands with a Horse write rows; a malformed receipt is dropped.
 */
import { describe, expect, it } from 'vitest';
import {
  noteHandTrialReceipt,
  trialReceiptFrom,
  trialReceiptRows,
  type HandTrialReceipt,
} from './HorseTrialHandReceipts.js';

const HAND = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const R = {
  trialId: '11111111-2222-4333-8444-555555555555',
  option: 'omahaOpenerFacingThreeBetRealisedPrice',
  arm: 'on' as const,
  before: 'call' as const,
  after: 'fold' as const,
  sizeChanged: false,
  applied: true,
  unread: false,
};

describe('trial receipt rows', () => {
  it('from the node on: the Horses paid 30 and put in 50 over the hand, 12 of it before the node: -20 + 12 = -8', () => {
    const list: HandTrialReceipt[] = [];
    noteHandTrialReceipt(list, R, { actionOrdinal: 7, horseInvestedBefore: 12 });
    const rows = trialReceiptRows(HAND, list, {
      paid: [
        { userId: 'h1', amount: 30 },
        { userId: 'p1', amount: 70 },
      ],
      contributions: new Map([
        ['h1', 30],
        ['h2', 20],
        ['p1', 50],
      ]),
      roster: [
        { userId: 'h1', isHorse: true },
        { userId: 'h2', isHorse: true },
        { userId: 'p1', isHorse: false },
      ],
      bigBlind: 2,
    });
    expect(rows).toEqual([
      {
        hand_id: HAND,
        trial_id: R.trialId,
        option: R.option,
        arm: 'on',
        action_ordinal: 7,
        verdict_before: 'call',
        verdict_after: 'fold',
        size_changed: false,
        applied: true,
        unread: false,
        from_node_chips: -8,
        big_blind: 2,
      },
    ]);
  });
  it('a hand with no person, or no Horse, writes nothing', () => {
    const list: HandTrialReceipt[] = [];
    noteHandTrialReceipt(list, R, { actionOrdinal: 1, horseInvestedBefore: 0 });
    const hand = (roster: Array<{ userId: string; isHorse: boolean }>) =>
      trialReceiptRows(HAND, list, { paid: [], contributions: new Map(), roster, bigBlind: 2 });
    expect(hand([{ userId: 'h1', isHorse: true }])).toEqual([]);
    expect(hand([{ userId: 'p1', isHorse: false }])).toEqual([]);
  });
  it('a malformed receipt or node is dropped; a receipt carries nothing but its closed fields', () => {
    const list: HandTrialReceipt[] = [];
    noteHandTrialReceipt(
      list,
      { ...R, arm: 'maybe' },
      { actionOrdinal: 1, horseInvestedBefore: 0 }
    );
    noteHandTrialReceipt(list, R, { actionOrdinal: -1, horseInvestedBefore: 0 });
    noteHandTrialReceipt(list, R, null);
    noteHandTrialReceipt(list, undefined, { actionOrdinal: 1, horseInvestedBefore: 0 });
    expect(list).toEqual([]);
    expect(Object.keys(trialReceiptFrom({ ...R, holeCards: ['As', 'Kd'] })!).sort()).toEqual(
      Object.keys(R).sort()
    );
  });
});
