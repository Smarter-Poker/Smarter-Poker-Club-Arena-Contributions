import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./engineAlerts.js', () => ({
  raiseEngineAlert: vi.fn().mockResolvedValue(undefined),
  resolveEngineAlert: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./supabase/client.js', () => ({
  supabase: {
    rpc: vi.fn(),
  },
}));

import { raiseEngineAlert, resolveEngineAlert } from './engineAlerts.js';
import { supabase } from './supabase/client.js';
import {
  evaluateWaitlistDeliverySla,
  findStuckWaitlistGames,
  maybeCheckWaitlistDeliverySla,
  parseCashSeatServiceReportMetrics,
  reportWaitlistDeliverySla,
  resetWaitlistDeliverySlaStateForTests,
  WAITLIST_SLA_ALERT_NAME,
  WAITLIST_SLA_COMPONENT,
  WAITLIST_SLA_POLL_INTERVAL_MS,
  WAITLIST_STUCK_GRACE_MS,
} from './waitlistDeliveryAlert.js';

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

describe('WaitlistDeliverySlaDegraded production alert', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWaitlistDeliverySlaStateForTests();
  });

  it('does not fire when totalHumanOffers < 5 even if ratios or latency are high', () => {
    const res = evaluateWaitlistDeliverySla({
      totalHumanOffers: 4,
      expiredUnseen: 4,
      medianDisplayLatencyMs: 9_000,
    });
    expect(res.degraded).toBe(false);
    expect(res.reasons).toEqual([]);
  });

  it('does not fire at exact boundary thresholds (10% expiredUnseen, 3000ms latency)', () => {
    const res = evaluateWaitlistDeliverySla({
      totalHumanOffers: 10,
      expiredUnseen: 1,
      medianDisplayLatencyMs: 3_000,
    });
    expect(res.degraded).toBe(false);
    expect(res.expiredUnseenBreached).toBe(false);
    expect(res.displayLatencyBreached).toBe(false);
  });

  it('fires when totalHumanOffers >= 5 and expiredUnseen / totalHumanOffers > 0.10', async () => {
    const res = await reportWaitlistDeliverySla({
      totalHumanOffers: 5,
      expiredUnseen: 1,
      medianDisplayLatencyMs: 1_200,
    });
    expect(res.degraded).toBe(true);
    expect(res.expiredUnseenBreached).toBe(true);
    expect(res.displayLatencyBreached).toBe(false);
    expect(raiseEngineAlert).toHaveBeenCalledTimes(1);
    const call = vi.mocked(raiseEngineAlert).mock.calls[0][0];
    expect(call.alertname).toBe(WAITLIST_SLA_ALERT_NAME);
    expect(call.component).toBe(WAITLIST_SLA_COMPONENT);
    expect(call.summary).not.toContain('\u2014');
    expect(call.description).not.toContain('\u2014');
  });

  it('fires when totalHumanOffers >= 5 and medianDisplayLatencyMs > 3000, then auto-resolves when healthy', async () => {
    const degraded = await reportWaitlistDeliverySla({
      totalHumanOffers: 8,
      expiredUnseen: 0,
      medianDisplayLatencyMs: 3_500,
    });
    expect(degraded.degraded).toBe(true);
    expect(degraded.displayLatencyBreached).toBe(true);
    expect(raiseEngineAlert).toHaveBeenCalledTimes(1);
    expect(resolveEngineAlert).not.toHaveBeenCalled();

    const recovered = await reportWaitlistDeliverySla({
      totalHumanOffers: 10,
      expiredUnseen: 1,
      medianDisplayLatencyMs: 1_500,
    });
    expect(recovered.degraded).toBe(false);
    expect(resolveEngineAlert).toHaveBeenCalledTimes(1);
    expect(resolveEngineAlert).toHaveBeenCalledWith(
      WAITLIST_SLA_ALERT_NAME,
      WAITLIST_SLA_COMPONENT,
      expect.any(String)
    );
    const resolveMsg = vi.mocked(resolveEngineAlert).mock.calls[0][2];
    expect(resolveMsg).not.toContain('\u2014');

    // Subsequent healthy check does not re-emit resolve
    await reportWaitlistDeliverySla({
      totalHumanOffers: 10,
      expiredUnseen: 0,
      medianDisplayLatencyMs: 900,
    });
    expect(resolveEngineAlert).toHaveBeenCalledTimes(1);
  });

  it('parses fn_cash_seat_service_report JSONB payloads cleanly', () => {
    expect(
      parseCashSeatServiceReportMetrics({
        valid_window: true,
        humans: {
          offered: 12,
          display_after_offer_p50_s: 3.4,
          end_reasons: { seated: 9, expired_unseen: 2 },
        },
      })
    ).toEqual({
      totalHumanOffers: 12,
      expiredUnseen: 2,
      medianDisplayLatencyMs: 3_400,
    });

    expect(parseCashSeatServiceReportMetrics({ valid_window: false })).toBeNull();
    expect(parseCashSeatServiceReportMetrics(null)).toBeNull();
  });

  it('polls fn_cash_seat_service_report on a 5-minute cadence with zero hot-path overhead', async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({
      data: {
        valid_window: true,
        humans: {
          offered: 6,
          display_after_offer_p50_s: 4.2,
          end_reasons: { expired_unseen: 0 },
        },
      },
      error: null,
    } as never);

    const first = await maybeCheckWaitlistDeliverySla(NOW);
    expect(first?.degraded).toBe(true);
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(raiseEngineAlert).toHaveBeenCalledTimes(1);

    // Within 5-minute cadence: skipped with zero DB queries
    const throttled = await maybeCheckWaitlistDeliverySla(NOW + 60_000);
    expect(throttled).toBeNull();
    expect(supabase.rpc).toHaveBeenCalledTimes(1);

    // After 5 minutes: queries again and auto-resolves when healthy
    vi.mocked(supabase.rpc).mockResolvedValueOnce({
      data: {
        valid_window: true,
        humans: {
          offered: 8,
          display_after_offer_p50_s: 1.1,
          end_reasons: { expired_unseen: 0 },
        },
      },
      error: null,
    } as never);
    const second = await maybeCheckWaitlistDeliverySla(NOW + WAITLIST_SLA_POLL_INTERVAL_MS);
    expect(second?.degraded).toBe(false);
    expect(supabase.rpc).toHaveBeenCalledTimes(2);
    expect(resolveEngineAlert).toHaveBeenCalledTimes(1);
  });
});
