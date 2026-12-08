/**
 * The production-shaped, memory-ON real-node replay (MemoryOnRealNodeReplay.ts; record:
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "P6"). Pins the two ways a grade replay went wrong on 2026-11-28:
 * opponent memory OFF, and a bet-read record built from SHOWN hands only. Public actions only; no card of a player
 * who did not show is read.
 */
import { describe, expect, it } from 'vitest';
import KK from '../engine/horseComplaints/kk-three-bettor-folds-to-a-4-bet.fixture.json';
import type { ComplaintAction, ExtractedHand } from '../engine/HorseComplaintReplay.js';
import { AsOfOpponentMemory, type HistoryHand } from './ReplayOpponentMemory.js';
import {
  AsOfBetRead,
  memoryModeOf,
  productionBetReadHandOf,
  replayJob,
  type PeopleExportHand,
  type ReplayLine,
} from './MemoryOnRealNodeReplay.js';

const DAY = 86_400_000;
const D0 = Date.parse('2026-11-20T00:00:00Z');
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

/** PLO5: the person bets the flop and is called, checks the turn and folds to a bet: a give-up, nothing shown. */
function giveUp(i: number): PeopleExportHand {
  return {
    id: uuid(i),
    gv: 'plo5',
    cc: ['Ah', '7d', '2c', 'Ks', '9h'],
    players: [
      { seat: 1, userId: 'person-a' },
      { seat: 2, userId: 'horse-b' },
    ],
    shown: {},
    actions: [
      { seat: 1, action: 'sb', amount: 1, stage: 'preflop', origin: 'forced' },
      { seat: 2, action: 'bb', amount: 2, stage: 'preflop', origin: 'forced' },
      { seat: 1, action: 'call', amount: 2, stage: 'preflop' },
      { seat: 2, action: 'check', amount: 0, stage: 'preflop' },
      { seat: 2, action: 'check', amount: 0, stage: 'flop', pot: 4, toCall: 0 },
      { seat: 1, action: 'bet', amount: 3, stage: 'flop', pot: 4, toCall: 0 },
      { seat: 2, action: 'call', amount: 3, stage: 'flop', pot: 7, toCall: 3 },
      { seat: 2, action: 'check', amount: 0, stage: 'turn', pot: 10, toCall: 0 },
      { seat: 1, action: 'check', amount: 0, stage: 'turn', pot: 10, toCall: 0 },
      { seat: 2, action: 'bet', amount: 7, stage: 'river', pot: 10, toCall: 0 },
      { seat: 1, action: 'fold', amount: 0, stage: 'river', pot: 17, toCall: 7 },
    ],
  };
}
/** The same line called down to a showdown where the person shows and the Horse does not. */
function mucked(i: number): PeopleExportHand {
  const h = giveUp(i);
  h.actions = h
    .actions!.slice(0, -1)
    .concat([{ seat: 1, action: 'call', amount: 7, stage: 'river', pot: 17, toCall: 7 }]);
  h.shown = { 'person-a': ['As', 'Ad', '4c', '5c', '6h'] };
  return h;
}

describe('the bet-read learner is fed as production feeds it: every hand, not only shown ones', () => {
  it('a give-up with no card shown is offered and learned (a shown-only feed would drop it)', () => {
    const hand = productionBetReadHandOf(giveUp(1))!;
    expect(hand.shown.size).toBe(0);
    expect(hand.showdown).toEqual([]);
    const br = new AsOfBetRead([{ dayMs: D0, hands: [giveUp(1), giveUp(2)] }]);
    br.learnThrough(D0 + 2 * DAY);
    expect(br.hands).toBe(2);
    expect(br.learned).toBe(2);
    expect(br.learnedWithoutAShownCard).toBe(2);
  });

  it('a live player who did not show is listed as mucked at the showdown; one who showed is not', () => {
    const hand = productionBetReadHandOf(mucked(3))!;
    expect([...hand.showdown!].sort((a, b) => a.user_id.localeCompare(b.user_id))).toEqual([
      { user_id: 'horse-b', mucked: true },
      { user_id: 'person-a', mucked: false },
    ]);
  });

  it('a day is learned only two UTC days after it (every hand in it is earlier than the decision), forward only', () => {
    const br = new AsOfBetRead([
      { dayMs: D0, hands: [giveUp(10)] },
      { dayMs: D0 + DAY, hands: [giveUp(11)] },
    ]);
    expect(br.learnThrough(D0 + 2 * DAY - 1)).toBe(0);
    expect(br.learnThrough(D0 + 2 * DAY)).toBe(1);
    expect(br.learnThrough(D0 + 3 * DAY)).toBe(2);
  });

  it("a game the learner does not read (hold'em) is not offered", () => {
    expect(productionBetReadHandOf({ ...giveUp(20), gv: 'nlh' })).toBeNull();
  });
});

describe('the replay refuses to grade with memory off unless asked by name, and says what it ran with', () => {
  it('no history or no bet-read: refused; asked by name: run and stamped off', () => {
    const br = new AsOfBetRead([]);
    const m = new AsOfOpponentMemory([]);
    expect(() => memoryModeOf({ history: null, betRead: null })).toThrow(/memory-on replay/);
    expect(() => memoryModeOf({ history: m, betRead: null })).toThrow(/memory-on replay/);
    expect(() => memoryModeOf({ history: null, betRead: br })).toThrow(/memory-on replay/);
    expect(memoryModeOf({ history: m, betRead: br })).toEqual({
      memory: 'on',
      betRead: 'production',
    });
    expect(memoryModeOf({ history: null, betRead: null, allowMemoryOff: true })).toEqual({
      memory: 'off',
      betRead: 'none',
    });
  });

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

  it('a memory-on run learns up to each decision and stamps memory on and the production bet-read', () => {
    const lines: ReplayLine[] = [];
    const { meta } = replayJob(
      { hands: [{ hand: extracted, nodes: [{ seat: 1, street: 'preflop', ord: 11 }] }] },
      [],
      {
        seeds: [1, 7, 42],
        memory: { history: new AsOfOpponentMemory(history(30)), betRead: new AsOfBetRead([]) },
        onLine: (l) => lines.push(l),
      }
    );
    expect(meta).toMatchObject({ memory: 'on', betRead: 'production', arms: ['off'] });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.error).toBeUndefined();
    expect(lines[0]!.learned).toBe(30);
    expect(Object.values(lines[0]!.arms!.off!.kinds).reduce((a, b) => a + b, 0)).toBe(3);
  });

  it('every replayed line carries the opponent traffic band; without a band file it says unbanded (adapt-audit build 1)', () => {
    const run = (bands: Parameters<typeof replayJob>[2]['bands']) => {
      const lines: ReplayLine[] = [];
      const { meta } = replayJob(
        { hands: [{ hand: extracted, nodes: [{ seat: 1, street: 'preflop', ord: 11 }] }] },
        [],
        {
          seeds: [1],
          memory: { history: new AsOfOpponentMemory(history(3)), betRead: new AsOfBetRead([]) },
          onLine: (l) => lines.push(l),
          bands,
        }
      );
      return { meta, line: lines[0]! };
    };
    const off = run(undefined);
    expect(off.meta.bands).toBe('none');
    expect(off.line.opponentBand).toBe('unbanded');
    const top = run({ [fx.variant.toLowerCase()]: new Map([['person-4', 'top1' as const]]) });
    expect(top.meta.bands).toBe('file');
    expect(top.line.error).toBeUndefined();
    expect(top.line.opponentBand).toBe('top1');
    expect(top.line.opponentPeople).toBe(1);
    expect(run({}).line.opponentBand).toBe('rest');
  });

  it('a memory-on run refuses a decision without its recorded time rather than replaying it without memory', () => {
    const lines: ReplayLine[] = [];
    const untimed = {
      ...extracted,
      actions: fx.actions.map((a) => ({ ...a, userId: ids[a.seat] })),
    };
    replayJob(
      { hands: [{ hand: untimed, nodes: [{ seat: 1, street: 'preflop', ord: 11 }] }] },
      [],
      {
        seeds: [1],
        memory: { history: new AsOfOpponentMemory(history(3)), betRead: new AsOfBetRead([]) },
        onLine: (l) => lines.push(l),
      }
    );
    expect(lines[0]!.error).toMatch(/needs the decision time/);
    expect(lines[0]!.arms).toBeUndefined();
  });
});
