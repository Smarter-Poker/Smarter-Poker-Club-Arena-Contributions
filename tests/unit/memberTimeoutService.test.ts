import { describe, expect, it } from 'vitest';
import {
  formatHoleCards,
  parseMemberTimeoutReport,
  timeoutReasonText,
} from '../../src/services/MemberTimeoutService';

describe('the member Timeout Report reads the RPC and says why in plain words', () => {
  it('formats hole cards and refuses a partial hand', () => {
    expect(
      formatHoleCards([
        { rank: 'K', suit: 'hearts' },
        { rank: 'K', suit: 'diamonds' },
      ])
    ).toBe('Kh Kd');
    expect(formatHoleCards([{ rank: 'K', suit: 'hearts' }, { rank: 'K' }])).toBeNull();
    expect(formatHoleCards(null)).toBeNull();
  });

  it('parses the jsonb and keeps a missing figure as null, never zero', () => {
    const report = parseMemberTimeoutReport({
      days: 14,
      timeouts: [
        {
          at: '2026-12-06T19:10:17Z',
          hand_number: 62128648,
          tournament_name: 'Satellite Into Sunday Funday Mini Main Event',
          hole_cards: [
            { rank: 'K', suit: 'hearts' },
            { rank: 'K', suit: 'diamonds' },
          ],
          street: 'flop',
          action: 'check',
          to_call: null,
          reason: 'late_action_refused',
          late_by_ms: 7500,
        },
      ],
      late_taps: [{ at: '2026-12-06T19:10:25Z', code: 'STALE_ACTION', count: 2 }],
    });
    expect(report?.timeouts[0]).toMatchObject({
      handNumber: 62128648,
      holeCards: 'Kh Kd',
      toCall: null,
      lateByMs: 7500,
    });
    expect(report?.lateTaps[0]).toEqual({
      at: '2026-12-06T19:10:25Z',
      code: 'STALE_ACTION',
      count: 2,
    });
    expect(parseMemberTimeoutReport(null)).toBeNull();
  });

  it('names each reason the engine records, with no em dash', () => {
    const texts = [
      timeoutReasonText({ reason: 'late_action_refused', lateByMs: 7500 }),
      timeoutReasonText({ reason: 'late_action_refused', lateByMs: null }),
      timeoutReasonText({ reason: 'sat_out', lateByMs: null }),
      timeoutReasonText({ reason: 'timeout', lateByMs: null }),
    ];
    expect(texts).toEqual([
      'Tap Arrived 7.5 Seconds Late And Was Refused',
      'Tap Arrived Late And Was Refused',
      'Folded While Sitting Out',
      'Clock Ran Out',
    ]);
    for (const text of texts) expect(text).not.toContain('—');
  });
});
