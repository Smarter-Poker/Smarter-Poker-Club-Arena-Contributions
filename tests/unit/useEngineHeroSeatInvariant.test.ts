import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { findAuthoritativeEngineHeroSeat } from '../../src/hooks/useEngineHeroSeatInvariant';
import { mapEngineSnapshot, type EngineSnapshot } from '../../src/utils/mapEngineSnapshot';

const ROOT = resolve(__dirname, '../..');
const HERO = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function makeSnapshot(players: EngineSnapshot['players']): EngineSnapshot {
  return {
    table_id: 'c2ffc015-0000-4000-8000-000000000001',
    hand_number: 10,
    stage: 'waiting',
    pot: 0,
    pots: [],
    community_cards: [],
    players,
    dealer_seat: 2,
    small_blind: 1,
    big_blind: 2,
    min_bet: 2,
    current_bet: 0,
    current_player: null,
    action_history: [],
    max_seats: 6,
  } as unknown as EngineSnapshot;
}

describe('useEngineHeroSeatInvariant buying_in parity', () => {
  it('REGRESSION: ignores hero seat_arrival=buying_in so tapping + never triggers EngineHeroSeatNotRendered or premature heroSeat', () => {
    const snap = makeSnapshot([
      {
        seat: 1,
        user_id: HERO,
        username: 'Hero',
        stack: 0,
        bet: 0,
        total_bet: 0,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        seat_arrival: 'buying_in',
      },
      {
        seat: 2,
        user_id: OTHER,
        username: 'Villain',
        stack: 200,
        bet: 0,
        total_bet: 0,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      },
    ]);

    const mapped = mapEngineSnapshot(snap, HERO, 6);
    expect(mapped.players.findIndex((p) => p?.id === HERO)).toBe(-1);
    expect(findAuthoritativeEngineHeroSeat(snap, HERO)).toBe(0);
  });

  it('asserts real seated hero when seat_arrival is undefined or seated', () => {
    const seatedSnap = makeSnapshot([
      {
        seat: 4,
        user_id: HERO,
        username: 'Hero',
        stack: 200,
        bet: 0,
        total_bet: 0,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        seat_arrival: 'seated',
      },
    ]);
    expect(findAuthoritativeEngineHeroSeat(seatedSnap, HERO)).toBe(4);

    const activeSnap = makeSnapshot([
      {
        seat: 3,
        user_id: HERO,
        username: 'Hero',
        stack: 200,
        bet: 0,
        total_bet: 0,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      },
    ]);
    expect(findAuthoritativeEngineHeroSeat(activeSnap, HERO)).toBe(3);
  });

  it('ignores another player buying_in while preserving hero seated check', () => {
    const snap = makeSnapshot([
      {
        seat: 1,
        user_id: OTHER,
        username: 'Other',
        stack: 0,
        bet: 0,
        total_bet: 0,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        seat_arrival: 'buying_in',
      },
      {
        seat: 5,
        user_id: HERO,
        username: 'Hero',
        stack: 150,
        bet: 0,
        total_bet: 0,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      },
    ]);
    expect(findAuthoritativeEngineHeroSeat(snap, HERO)).toBe(5);
  });

  it('returns 0 for guest, empty snapshot, or invalid seat numbers', () => {
    expect(findAuthoritativeEngineHeroSeat(null, HERO)).toBe(0);
    expect(findAuthoritativeEngineHeroSeat(makeSnapshot([]), HERO)).toBe(0);
    expect(findAuthoritativeEngineHeroSeat(makeSnapshot([]), 'guest')).toBe(0);
    expect(findAuthoritativeEngineHeroSeat({ players: [{ user_id: HERO, seat: 0 }] }, HERO)).toBe(
      0
    );
  });

  it('source contract: mapEngineSnapshot and useEngineHeroSeatInvariant both exclude buying_in for hero', () => {
    const mapperSrc = readFileSync(resolve(ROOT, 'src/utils/mapEngineSnapshot.ts'), 'utf8');
    const hookSrc = readFileSync(resolve(ROOT, 'src/hooks/useEngineHeroSeatInvariant.ts'), 'utf8');
    expect(mapperSrc).toContain("p.seat_arrival === 'buying_in' && p.user_id === heroUserId");
    expect(hookSrc).toContain("mine.seat_arrival === 'buying_in'");
  });
});
