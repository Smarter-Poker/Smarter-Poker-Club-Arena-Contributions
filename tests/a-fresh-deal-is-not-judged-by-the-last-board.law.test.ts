/**
 * LAW: A FRESH DEAL IS NOT JUDGED BY THE LAST HAND'S BOARD (2026-12-06)
 *
 * Coachtim68, Satellite Into Sunday Funday Mini Main Event, table d596b428,
 * 2026-12-06: six "hole-card push refused: collides-with-board" reports in
 * fifty minutes, every one with rowHand equal to liveHand. Across all players,
 * 14 refusals for 5 people in the 7 days before, all the same shape.
 *
 * HOW. HAND_STARTED moves `heroHandRef` to the new hand at once, but the board
 * the doors compare against is read from committed table state, which still
 * shows the previous hand's five cards until React commits the new hand. The
 * hero's new holding arrives in that gap, shares a card with the old board
 * (one deal in five at hold'em), and was refused as "impossible". The recovery
 * poll then read the same stale board and refused the same row again, so on a
 * phone that was running seconds behind the hero sat with no cards through
 * their own decision.
 *
 * WHAT HOLDS NOW. Every door and the net pass the board's own hand number, and
 * a board from an older hand never judges a newer holding. A board from the
 * SAME hand still refuses a collision, which remains physically impossible.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { boardCanJudgeHolding, heroHoleCardsAreForThisHand } from '../src/lib/tableCardDisplay';

const TABLE = 'd596b428-747d-4394-8fa9-1c3a09bd64b7';
// Hand 62131835: hero dealt 8c 3c; hand 62131683's river board was Qd 3s 8c 8s 5h.
const HERO_83S = [
  { rank: '8', suit: 'clubs' },
  { rank: '3', suit: 'clubs' },
];
const PREVIOUS_BOARD = [
  { rank: 'Q', suit: 'diamonds' },
  { rank: '3', suit: 'spades' },
  { rank: '8', suit: 'clubs' },
  { rank: '8', suit: 'spades' },
  { rank: '5', suit: 'hearts' },
];

describe('LAW: a fresh deal is not judged by the last hand board', () => {
  it('accepts the reported case: row == live hand, board still the previous hand', () => {
    expect(
      heroHoleCardsAreForThisHand({
        rowTableId: TABLE,
        tableId: TABLE,
        rowHandNumber: 62131835,
        currentHandNumber: 62131835,
        boardHandNumber: 62131683,
        cards: HERO_83S,
        boards: [PREVIOUS_BOARD, [], []],
      })
    ).toEqual({ ok: true });
  });

  it('still refuses a real collision on the same hand board', () => {
    expect(
      heroHoleCardsAreForThisHand({
        rowTableId: TABLE,
        tableId: TABLE,
        rowHandNumber: 62131835,
        currentHandNumber: 62131835,
        boardHandNumber: 62131835,
        cards: HERO_83S,
        boards: [PREVIOUS_BOARD, [], []],
      })
    ).toEqual({ ok: false, reason: 'collides-with-board' });
  });

  it('keeps the board as evidence when either hand is unknown', () => {
    expect(boardCanJudgeHolding(0, 62131683)).toBe(true);
    expect(boardCanJudgeHolding(62131835, 0)).toBe(true);
    expect(boardCanJudgeHolding(undefined, undefined)).toBe(true);
    expect(boardCanJudgeHolding(62131835, 62131835)).toBe(true);
    expect(boardCanJudgeHolding(62131683, 62131835)).toBe(true);
    expect(boardCanJudgeHolding(62131835, 62131683)).toBe(false);
  });

  it('every door and the net pass the board hand number', () => {
    const src = readFileSync(resolve(__dirname, '../src/pages/TablePage.tsx'), 'utf8');
    // The realtime push door.
    expect(src).toMatch(
      /heroHoleCardsAreForThisHand\(\{[\s\S]{0,600}boardHandNumber: boardNow\.handNumber/
    );
    // The recovery poll.
    expect(src).toMatch(
      /boardCanJudgeHolding\(\(data as \{ hand_number\?: unknown \}\)\.hand_number, board\.handNumber\)/
    );
    // The net under all doors.
    expect(src).toMatch(
      /boardCanJudgeHolding\(heroCardsHandRef\.current, tableState\.handNumber \?\? 0\)/
    );
  });
});
