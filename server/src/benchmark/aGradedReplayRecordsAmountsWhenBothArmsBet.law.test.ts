/**
 * LAW: A GRADED REPLAY RECORDS THE AMOUNT OF EVERY WAGER, AND A SIZE-ONLY DIFFERENCE BETWEEN ARMS IS A CHANGE
 * (lead-14 worker BARREL2, 2026-12-03; record: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "omahaBarrelPlanRollIsPriced
 * v2").
 *
 * WHY. omahaBarrelPlanRollIsPriced v1 replaced the V7 turn barrel rolls by the V38 engine's decision, and with it the
 * rolled bet SIZE by V38's own size. Every grade of v1 recorded the action kind only (the lane harness stored {k, rc};
 * MemoryOnRealNodeReplay.replayJob kept kinds and receipts and dropped the amounts replayAt computes), so the size it
 * handed over was never graded: 3.6% of both-bet node-seeds changed size, 44.1% of them under 0.4 pot where people
 * raise .294 (bar Z3 FAILED when finally graded with amounts).
 *
 * WHAT. The memory-ON replay writes, per arm and per seed, the kind and the amount of every wager (and the pot), and
 * replayArmChanges counts a size-only difference as a change and refuses a both-wager seed without an amount. Fails
 * if the amounts are dropped or the comparison goes back to kinds only (mutation-checked).
 */
import { describe, expect, it } from 'vitest';
import KK from '../engine/horseComplaints/kk-three-bettor-folds-to-a-4-bet.fixture.json';
import type { ComplaintAction, ExtractedHand } from '../engine/HorseComplaintReplay.js';
import { AsOfOpponentMemory, type HistoryHand } from './ReplayOpponentMemory.js';
import {
  AsOfBetRead,
  REPLAY_SIZE_CHANGE_POT_SHARE,
  replayArmChanges,
  replayJob,
  type ReplayLine,
} from './MemoryOnRealNodeReplay.js';

const DAY = 86_400_000;
const D0 = Date.parse('2026-11-20T00:00:00Z');
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

describe('LAW: a graded replay records amounts whenever both arms bet', () => {
  // The committed KK complaint as an extracted hand: the Horse in seat 1 decides at ord 11 against person-4.
  const fx = KK as unknown as {
    variant: string;
    hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
    actions: ComplaintAction[];
  };
  const ids = ['', 'h1', 'h2', 'h3', 'person-4', 'h5', 'h6'];
  const T = D0 + 10 * DAY;
  const extracted: ExtractedHand = {
    handId: uuid(99),
    variant: fx.variant,
    bigBlind: 2,
    smallBlind: 1,
    players: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, userId: ids[seat]!, isHorse: seat !== 4 })),
    horseHoleCards: { h1: fx.hole['1']! },
    actions: fx.actions.map(
      (a) => ({ ...a, userId: ids[a.seat], timestamp: T + a.ord }) as ComplaintAction
    ),
  };
  const history = (n: number): HistoryHand[] =>
    Array.from({ length: n }, (_, i) => ({
      id: uuid(200 + i),
      settledAtMs: D0 + i * 1000,
      variant: 'nlh',
      tableId: uuid(7),
      handNumber: 1_000_000 + i,
      tournament: false,
      speed: 'table',
      bigBlind: 2,
      board: [],
      showdown: null,
      dealt: 2,
      players: [
        { seat: 1, userId: 'person-4' },
        { seat: 2, userId: 'h1' },
      ],
      actions: [
        {
          seat: 1,
          userId: 'person-4',
          action: 'sb',
          amount: 1,
          stage: 'preflop',
          timestamp: D0 + i * 1000 - 5000,
          origin: 'forced',
        },
        {
          seat: 2,
          userId: 'h1',
          action: 'bb',
          amount: 2,
          stage: 'preflop',
          timestamp: D0 + i * 1000 - 4999,
          origin: 'forced',
        },
        {
          seat: 1,
          userId: 'person-4',
          action: 'raise',
          amount: 6,
          stage: 'preflop',
          timestamp: D0 + i * 1000 - 4998,
        },
        {
          seat: 2,
          userId: 'h1',
          action: 'fold',
          amount: 0,
          stage: 'preflop',
          timestamp: D0 + i * 1000 - 4997,
        },
      ],
    })) as unknown as HistoryHand[];

  const SEEDS = [1, 7, 42];
  const run = (): ReplayLine => {
    const lines: ReplayLine[] = [];
    replayJob(
      { hands: [{ hand: extracted, nodes: [{ seat: 1, street: 'preflop', ord: 11 }] }] },
      [],
      {
        seeds: SEEDS,
        // a second arm that changes nothing here: both arms wager at every seed
        armSpecs: { b: ['omahaBarrelPlanRollIsPriced'] },
        memory: { history: new AsOfOpponentMemory(history(30)), betRead: new AsOfBetRead([]) },
        onLine: (l) => lines.push(l),
      }
    );
    return lines[0]!;
  };

  it('every arm records each seed in order, with the amount of every wager and the pot', () => {
    const line = run();
    expect(line.error).toBeUndefined();
    expect(line.potBb).toBeGreaterThan(0);
    let wagers = 0;
    for (const arm of ['off', 'b']) {
      const a = line.arms![arm]!;
      expect(a.seeds).toHaveLength(SEEDS.length);
      for (const s of a.seeds) {
        if (s.k === 'raise' || s.k === 'jam') {
          wagers++;
          expect(Number.isFinite(s.bb)).toBe(true);
          expect(s.bb!).toBeGreaterThan(0);
        } else expect(s.bb).toBeNull();
      }
    }
    // the node is a wager on every seed in both arms: the law is exercised, not vacuous
    expect(wagers).toBe(2 * SEEDS.length);
    const c = replayArmChanges(line, 'off', 'b');
    expect(c).toEqual({ seeds: SEEDS.length, kind: 0, size: 0, bothBet: SEEDS.length });
  });

  it('a size-only difference between two arms is counted as a change; a kind difference as a kind change', () => {
    const line: ReplayLine = {
      hand: 'h',
      seat: 1,
      street: 'turn',
      ord: 9,
      tag: null,
      potBb: 100,
      arms: {
        off: {
          kinds: { raise: 3 },
          receipts: [],
          seeds: [
            { k: 'raise', bb: 30 },
            { k: 'raise', bb: 75 },
            { k: 'check', bb: null },
          ],
        },
        on: {
          kinds: { raise: 3 },
          receipts: [],
          seeds: [
            { k: 'raise', bb: 75 },
            { k: 'raise', bb: 75 + (REPLAY_SIZE_CHANGE_POT_SHARE * 100) / 2 },
            { k: 'raise', bb: 50 },
          ],
        },
      },
    };
    // same kind counts in both arms: a kind-only grade would call this node unchanged
    expect(line.arms!.off!.kinds).toEqual(line.arms!.on!.kinds);
    expect(replayArmChanges(line, 'off', 'on')).toEqual({ seeds: 3, kind: 1, size: 1, bothBet: 2 });
  });

  it('a both-wager seed without an amount is refused, never counted unchanged', () => {
    const line: ReplayLine = {
      hand: 'h',
      seat: 1,
      street: 'turn',
      ord: 9,
      tag: null,
      potBb: 100,
      arms: {
        off: { kinds: { raise: 1 }, receipts: [], seeds: [{ k: 'raise', bb: null }] },
        on: { kinds: { raise: 1 }, receipts: [], seeds: [{ k: 'raise', bb: 40 }] },
      },
    };
    expect(() => replayArmChanges(line, 'off', 'on')).toThrow(/size change would be invisible/);
  });
});
