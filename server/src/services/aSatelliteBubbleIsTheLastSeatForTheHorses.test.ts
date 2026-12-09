/**
 * THE HORSES' SATELLITE BUBBLE IS THE LAST SEAT (Dan 2026-12-08).
 *
 * Satellite 414b178c froze 19 seats at 25 and a 2-chip left over for 20th
 * (award depth 20). The Horses' tournament context took the award depth as
 * the money line: at 20 left, with one seat still to win, every Horse read
 * inMoney and nearBubble switched off. The left-over place is a small cash
 * place (it stays in payoutPct at its true share); the bubble is the seat
 * line, the same satelliteBubbleLines the hand-for-hand stage reads.
 */
import { describe, expect, it } from 'vitest';
import { deriveContext } from './TournamentBrainContext.js';

const NOW_MS = Date.UTC(2026, 11, 8, 20, 0, 0);

const row = (pool: number) => ({
  format_contract: 'mtt-v2',
  effective_max_players: 200,
  tournament_type: 'MTT',
  variant: 'satellite',
  max_players: 100,
  table_size: 9,
  payout_structure: null,
  prize_pool: pool,
  prize_pool_finalized: true,
  bounty_pool: 0,
  is_pko: false,
  is_bounty: false,
  satellite_seats: 0,
  satellite_target_id: '05d8b904-2264-4627-9bb2-811111016e07',
});

function fidelity(seats: number, ticket: number, leftOver: number) {
  return {
    mysteryInventory: 'known' as const,
    satelliteEntitlements: 'known' as const,
    entitlementRows: [
      ...Array.from({ length: seats }, (_, index) => ({
        position: index + 1,
        award_kind: 'seat_or_cash',
        ticket_value: ticket,
        remainder_value: 0,
      })),
      ...(leftOver > 0
        ? [{ position: seats + 1, award_kind: 'cash', ticket_value: 0, remainder_value: leftOver }]
        : []),
    ],
  };
}

function context(playersLeft: number, seats: number, ticket: number, leftOver: number) {
  const pool = seats * ticket + leftOver;
  const stacks = Array.from({ length: playersLeft }, () => 10_000);
  return deriveContext(
    row(pool) as never,
    playersLeft,
    60,
    10_000 * playersLeft,
    stacks,
    [],
    [],
    0,
    {},
    NOW_MS,
    fidelity(seats, ticket, leftOver)
  );
}

describe('the Horses read a satellite bubble at its last seat (414b178c: 19 seats, 2 left over)', () => {
  it('at 20 left the field is on the bubble, not in the money', () => {
    const ctx = context(20, 19, 25, 2);
    expect(ctx.contextIssues).not.toContain('satellite_award_depth_unavailable');
    expect(ctx.satellite).toBe(true);
    expect(ctx.satelliteSeats).toBe(19);
    expect(ctx.spotsPaid).toBe(19);
    expect(ctx.inMoney).toBe(false);
    expect(ctx.nearBubble).toBe(true);
    expect(ctx.handForHandExpected).toBe(true);
  });

  it('keeps the left-over place as a small cash place in the payout shares', () => {
    const ctx = context(20, 19, 25, 2);
    expect(ctx.payoutPct).toHaveLength(20);
    expect(ctx.payoutPct[19]).toBeCloseTo((100 * 2) / 477, 6);
    expect(ctx.payoutPct[0]).toBeCloseTo((100 * 25) / 477, 6);
  });

  it('at 21 left hand-for-hand is not yet expected; at 19 every seat is decided', () => {
    expect(context(21, 19, 25, 2).handForHandExpected).toBe(false);
    const done = context(19, 19, 25, 2);
    expect(done.inMoney).toBe(true);
    expect(done.handForHandExpected).toBe(false);
  });
});

describe('a big left over (8c42f15e: 17 seats, 10.50 left over) is protected hand for hand', () => {
  it('expects hand-for-hand from one off the left-over place down to one off the seats', () => {
    expect(context(20, 17, 25, 10.5).handForHandExpected).toBe(false);
    expect(context(19, 17, 25, 10.5).handForHandExpected).toBe(true);
    const leftOverPlace = context(18, 17, 25, 10.5);
    expect(leftOverPlace.handForHandExpected).toBe(true);
    expect(leftOverPlace.spotsPaid).toBe(17);
    expect(leftOverPlace.inMoney).toBe(false);
    expect(leftOverPlace.nearBubble).toBe(true);
  });
});
