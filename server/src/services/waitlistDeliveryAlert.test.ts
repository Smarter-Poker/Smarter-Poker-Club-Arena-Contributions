import { describe, expect, it } from 'vitest';
import { findStuckWaitlistGames, WAITLIST_STUCK_GRACE_MS } from './waitlistDeliveryAlert.js';

const NOW = Date.parse('2026-12-08T04:30:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('findStuckWaitlistGames (Dan 2026-12-07)', () => {
  const fullTable = { id: 't1', cluster_id: 'g1', lifecycle: 'live', max_players: 9 };
  const nineSeats = new Map([['t1', Array.from({ length: 9 }, (_, i) => ({ user_id: `p${i}` }))]]);

  it('flags a full game with >= 3 waiters older than 30s and no opening table', () => {
    const stuck = findStuckWaitlistGames({
      openRows: [
        { game_id: 'g1', status: 'waiting', created_at: ago(90_000) },
        { game_id: 'g1', status: 'waiting', created_at: ago(60_000) },
        { game_id: 'g1', status: 'waiting', created_at: ago(WAITLIST_STUCK_GRACE_MS + 5_000) },
      ],
      tables: [fullTable],
      seatsByTable: nineSeats,
      excludedGameIds: new Set(),
      nowMs: NOW,
    });
    expect(stuck).toHaveLength(1);
    expect(stuck[0].gameId).toBe('g1');
    expect(stuck[0].waitingCount).toBe(3);
  });

  it('does not flag when an opening feeder table already exists or count < 3 or 3rd waiter is fresh', () => {
    expect(
      findStuckWaitlistGames({
        openRows: [
          { game_id: 'g1', status: 'waiting', created_at: ago(90_000) },
          { game_id: 'g1', status: 'waiting', created_at: ago(60_000) },
          { game_id: 'g1', status: 'waiting', created_at: ago(40_000) },
        ],
        tables: [fullTable, { id: 't2', cluster_id: 'g1', lifecycle: 'opening', max_players: 9 }],
        seatsByTable: nineSeats,
        excludedGameIds: new Set(),
        nowMs: NOW,
      })
    ).toEqual([]);

    expect(
      findStuckWaitlistGames({
        openRows: [
          { game_id: 'g1', status: 'waiting', created_at: ago(90_000) },
          { game_id: 'g1', status: 'waiting', created_at: ago(60_000) },
          { game_id: 'g1', status: 'waiting', created_at: ago(10_000) },
        ],
        tables: [fullTable],
        seatsByTable: nineSeats,
        excludedGameIds: new Set(),
        nowMs: NOW,
      })
    ).toEqual([]);
  });
});
