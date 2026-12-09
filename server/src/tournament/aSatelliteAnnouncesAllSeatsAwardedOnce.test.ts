/**
 * "ALL 19 SEATS AWARDED" (Dan 2026-12-08). When the satellite finish commits,
 * the tables are told once that every seat is decided, before the
 * satellite_qualifiers receipt moves each player to their result. A cleanup
 * that fails and is retried from the same receipt does not announce again.
 * Runs the real cleanupCommittedSatelliteQualifiers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  reportWarning: vi.fn(),
  describeError: (value: unknown) => String(value),
}));

import { TournamentManager } from './TournamentManager.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(1);
const TARGET = id(7);

function receipt(seats: number, remainder: { position: number; amount: number } | null) {
  return {
    receiptVersion: 3,
    tournamentId: EVENT,
    targetId: TARGET,
    qualifierIds: Array.from({ length: seats }, (_, i) => id(100 + i)),
    ticketAwardCount: seats,
    awards: [],
    remainder: remainder ? { userId: id(300), ...remainder } : null,
    sourceCloseout: { sourceTableIds: [id(3), id(4)] },
  };
}

function manager(cleanups: boolean[]) {
  const m: any = new TournamentManager(EVENT, {} as any, id(9), performance.now() + 60000);
  m.running = false;
  m.observeCommittedSatelliteReceipt = vi.fn();
  m.retireBlindClockAfterCommittedTerminal = vi.fn();
  m.retireCompletedCustodyAfterTerminalCleanup = vi.fn();
  m.requestUrgentEliminationSweepAfter = vi.fn();
  m.broadcast = vi.fn(async () => true);
  m.cleanupCommittedTablesAndManager = vi.fn(async () => cleanups.shift() ?? true);
  return m;
}

afterEach(() => vi.restoreAllMocks());

describe('the satellite finish announces all seats awarded', () => {
  it('broadcasts one satellite_seats_awarded with the seats and the left-over place, before the receipt', async () => {
    const m = manager([true]);
    await m.cleanupCommittedSatelliteQualifiers(receipt(19, { position: 20, amount: 2 }));
    const events = m.broadcast.mock.calls.map((call: any[]) => call[0]);
    expect(events).toEqual(['satellite_seats_awarded', 'satellite_qualifiers']);
    expect(m.broadcast).toHaveBeenCalledWith('satellite_seats_awarded', {
      tournamentId: EVENT,
      seats: 19,
      targetId: TARGET,
      leftOverPlace: 20,
      leftOverValue: 2,
    });
  });

  it('announces exactly once when the cleanup is retried from the same receipt', async () => {
    const m = manager([false, true]);
    m.running = true;
    const r = receipt(17, { position: 18, amount: 10.5 });
    await m.cleanupCommittedSatelliteQualifiers(r);
    await m.cleanupCommittedSatelliteQualifiers(r);
    const awarded = m.broadcast.mock.calls.filter(
      (call: any[]) => call[0] === 'satellite_seats_awarded'
    );
    expect(awarded).toHaveLength(1);
    expect(
      m.broadcast.mock.calls.filter((call: any[]) => call[0] === 'satellite_qualifiers')
    ).toHaveLength(2);
  });

  it('names no left-over place when the left over was folded into the last seat', async () => {
    const m = manager([true]);
    await m.cleanupCommittedSatelliteQualifiers(receipt(5, { position: 5, amount: 40 }));
    expect(m.broadcast).toHaveBeenCalledWith(
      'satellite_seats_awarded',
      expect.objectContaining({ seats: 5, leftOverPlace: null, leftOverValue: null })
    );
  });

  it('names no left-over place for an exact division', async () => {
    const m = manager([true]);
    await m.cleanupCommittedSatelliteQualifiers(receipt(19, null));
    expect(m.broadcast).toHaveBeenCalledWith(
      'satellite_seats_awarded',
      expect.objectContaining({ seats: 19, leftOverPlace: null, leftOverValue: null })
    );
  });
});
