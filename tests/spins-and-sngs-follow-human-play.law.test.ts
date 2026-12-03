/**
 * LAW - SPINS AND SIT AND GOS FOLLOW HUMAN PLAY (Dan 2026-12-03):
 * "i would even cut the cash games by 33% more then your suggestion... we
 * don't need this many running for a hand full of humans... make sure you
 * audit the spins as well. make the same 'downgrades' to spins and sit n go's
 * as well please."
 *
 * Measured on production (read-only): the most Spins with a person on them at
 * one moment in ANY Chicago hour since the ladder settled (2026-11-10 ..
 * 2026-12-03) was 3, the most Heads-Up games 4, while the fleet started a flat
 * ~107 Spins a day. The horse-seeded Spin board is a third below the demand
 * baseline (3 + 2 headroom = 5), rounded up: 4. The Heads-Up board was already
 * below its human maximum at 2; a third below is 1.
 *
 * This law refuses a horse-seeded target that creeps back up without a new
 * measurement, a Spin target below the most Spins people ever used at once,
 * and - the part that keeps people whole - any coupling of these targets to
 * the empty 0/3 and 0/2 catalogue or to the 3-7 minute arrival a person gets
 * when they sit. A person is never refused or made to wait longer by this cut.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HUMAN_ARRIVAL_MAX_MS,
  HUMAN_ARRIVAL_MIN_MS,
  SNG_BOARD_OPEN_TARGET,
  SPIN_BOARD_OPEN_TARGET,
  SPIN_IMMEDIATE_SEED_FLOOR,
  SPIN_MAX_TWO_OF_THREE,
  seatFirstSeedsAllowedThisTick,
} from '../server/src/config/seatFirstLadder';

const ROOT = join(__dirname, '..');
const RECURRING = readFileSync(
  join(ROOT, 'server/src/services/TournamentRecurringService.ts'),
  'utf8'
);

/** Most Spins / Heads-Up games with a person on them at one moment, any hour. */
const HUMAN_MAX_CONCURRENT_SPINS = 3;
const HUMAN_MAX_CONCURRENT_HEADS_UP = 4;
/** The demand baseline is that maximum plus two of headroom, like the cash floor. */
const SPIN_BASELINE = HUMAN_MAX_CONCURRENT_SPINS + 2;

describe('horse-seeded Spin and Heads-Up boards follow human play (Dan 2026-12-03)', () => {
  it('the Spin target is a third below the demand baseline, rounded up', () => {
    expect(SPIN_BOARD_OPEN_TARGET).toBe(Math.ceil((SPIN_BASELINE * 2) / 3));
    expect(SPIN_BOARD_OPEN_TARGET).toBe(4);
  });

  it('the Spin target never falls below the most Spins people ever used at once', () => {
    expect(SPIN_BOARD_OPEN_TARGET).toBeGreaterThanOrEqual(HUMAN_MAX_CONCURRENT_SPINS);
  });

  it('the Heads-Up target is a third below the old couple, and still below human demand', () => {
    expect(SNG_BOARD_OPEN_TARGET).toBe(1);
    expect(SNG_BOARD_OPEN_TARGET).toBeLessThan(HUMAN_MAX_CONCURRENT_HEADS_UP);
    expect(seatFirstSeedsAllowedThisTick('sng', 0, null, Date.now(), 12)).toBe(1);
    expect(seatFirstSeedsAllowedThisTick('sng', 1, null, Date.now(), 12)).toBe(0);
  });

  it('the smaller Spin cohort still mixes 1/3 and 2/3', () => {
    expect(SPIN_MAX_TWO_OF_THREE).toBeLessThan(SPIN_BOARD_OPEN_TARGET);
    expect(SPIN_IMMEDIATE_SEED_FLOOR).toBeLessThanOrEqual(SPIN_BOARD_OPEN_TARGET);
  });
});

describe('a person is never refused or made to wait longer', () => {
  it('a person who sits is still joined in 3-7 minutes', () => {
    expect(HUMAN_ARRIVAL_MIN_MS).toBe(3 * 60_000);
    expect(HUMAN_ARRIVAL_MAX_MS).toBe(7 * 60_000);
  });

  it('the empty 0/3 and 0/2 catalogue has its own budget, independent of the horse-seeded target', () => {
    // Both launchers keep two budgets: `seedBudget` is the only one the
    // target caps; `budget` opens every missing option empty even at room 0.
    const matches = RECURRING.match(
      /const seedBudget = \{ left: Math\.min\(room, boardBudgetShares\(1\)\) \};\s*const budget = \{ left: boardBudgetShares\(1\) \};/g
    );
    expect(matches?.length).toBe(2);
  });

  it('the target counts only boards the room-reader saw opened, never cancels one', () => {
    const room = RECURRING.slice(
      RECURRING.indexOf('private async seatFirstBoardRoom('),
      RECURRING.indexOf('private async openedSeatFirstBoards(')
    );
    expect(room).toMatch(/boardOpenTarget\(variant\) - count/);
    expect(room).not.toMatch(/atomic_cancel_tournament|status: 'CANCELLED'/);
  });
});
