import { afterEach, describe, expect, it } from 'vitest';
import {
  PLAYER_EXPERIENCE_WINDOW_MS,
  PlayerExperienceTelemetry,
  __resetPlayerExperienceTelemetry,
  isAbnormalWsCloseCode,
} from './PlayerExperienceTelemetry.js';

afterEach(() => {
  __resetPlayerExperienceTelemetry();
});

describe('PlayerExperienceTelemetry', () => {
  it('returns clean nulls before any samples exist', () => {
    const t = new PlayerExperienceTelemetry();
    const snap = t.snapshot(1_000_000);
    expect(snap.reconnectP95Ms).toBeNull();
    expect(snap.firstHandAfterThawMs).toBeNull();
    expect(snap.wsDisconnectRatePct).toBeNull();
    expect(snap.samples).toEqual({
      reconnects: 0,
      wsOpened: 0,
      wsClosed: 0,
      wsAbnormalClosed: 0,
      wsActive: 0,
    });
  });

  it('computes rolling-window reconnectP95Ms accurately and expires stale samples', () => {
    const t = new PlayerExperienceTelemetry();
    const base = 1_700_000_000_000;
    // 20 samples: 1..19 are 10..190ms, 20th is 950ms -> nearest-rank p95 (index 18) = 190ms
    for (let i = 1; i <= 19; i++) {
      t.recordWsConnected(i * 10, base + i * 100);
    }
    t.recordWsConnected(950, base + 2000);

    const fresh = t.snapshot(base + 3000);
    expect(fresh.reconnectP95Ms).toBe(190);
    expect(fresh.samples.reconnects).toBe(20);

    // After the 5-minute window expires, reconnectP95Ms returns null until new samples arrive.
    const expired = t.snapshot(base + PLAYER_EXPERIENCE_WINDOW_MS + 10_000);
    expect(expired.reconnectP95Ms).toBeNull();
    expect(expired.samples.reconnects).toBe(0);
  });

  it('measures firstHandAfterThawMs whether thaw is observed before or after hand_started', () => {
    const t = new PlayerExperienceTelemetry();
    const t0 = 1_700_000_000_000;

    // Case A: thaw observed first, then first hand dealt 1,450ms later.
    t.observeThawStarted(t0);
    expect(t.snapshot(t0 + 500).firstHandAfterThawMs).toBeNull();
    t.recordHandDealt(t0 + 1450);
    t.recordHandDealt(t0 + 4000); // second hand must not overwrite first-hand latency
    expect(t.snapshot(t0 + 5000).firstHandAfterThawMs).toBe(1450);

    // Idempotent re-observation of the same thaw timestamp preserves measurement.
    t.observeThawStarted(t0);
    expect(t.snapshot(t0 + 6000).firstHandAfterThawMs).toBe(1450);

    // Case B: a new thaw starts, a hand deals 820ms after thaw start BEFORE observeThawStarted runs.
    const t1 = t0 + 100_000;
    t.recordHandDealt(t1 + 820);
    t.recordHandDealt(t1 + 2100);
    t.observeThawStarted(t1);
    expect(t.snapshot(t1 + 3000).firstHandAfterThawMs).toBe(820);
  });

  it('tracks rolling-window abnormal WS disconnect rate % without counting normal closes or graceful shutdown', () => {
    expect(isAbnormalWsCloseCode(1000)).toBe(false);
    expect(isAbnormalWsCloseCode(1001)).toBe(false);
    expect(isAbnormalWsCloseCode(1012)).toBe(false);
    expect(isAbnormalWsCloseCode(4404)).toBe(false);
    expect(isAbnormalWsCloseCode(1006)).toBe(true);
    expect(isAbnormalWsCloseCode(4429)).toBe(true);
    expect(isAbnormalWsCloseCode(undefined)).toBe(true);

    const t = new PlayerExperienceTelemetry();
    const base = 1_700_000_000_000;
    for (let i = 0; i < 100; i++) {
      t.recordWsConnected(25, base + i * 10);
    }
    // 10 normal closes (1000/1001/1012) + 3 abnormal closes (1006/4429) + 2 graceful shutdown closes
    for (let i = 0; i < 10; i++) t.recordWsClosed({ code: 1000 }, base + 2000);
    t.recordWsClosed({ code: 1006 }, base + 2100);
    t.recordWsClosed({ code: 1006 }, base + 2200);
    t.recordWsClosed({ code: 4429 }, base + 2300);
    t.recordWsClosed({ code: 1006, gracefulShutdown: true }, base + 2400);
    t.recordWsClosed({ code: 1006, gracefulShutdown: true }, base + 2500);

    const snap = t.snapshot(base + 3000);
    // 3 abnormal / 100 opened = 3.0%
    expect(snap.wsDisconnectRatePct).toBe(3);
    expect(snap.samples.wsOpened).toBe(100);
    expect(snap.samples.wsClosed).toBe(15);
    expect(snap.samples.wsAbnormalClosed).toBe(3);
    expect(snap.samples.wsActive).toBe(85);
  });

  it('counts explicit { abnormal: true } drops on close code 1001 unless gracefulShutdown is true', () => {
    const t = new PlayerExperienceTelemetry();
    const base = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) {
      t.recordWsConnected(15, base + i * 10);
    }
    // Server-initiated abnormal drops with close code 1001 (heartbeat timeout, transport send failed).
    t.recordWsClosed({ code: 1001, abnormal: true }, base + 1000);
    t.recordWsClosed({ code: 1001, abnormal: true }, base + 1100);
    // Graceful shutdown overrides abnormal even if passed.
    t.recordWsClosed({ code: 1001, abnormal: true, gracefulShutdown: true }, base + 1200);
    // Ordinary 1001 close stays normal.
    t.recordWsClosed({ code: 1001 }, base + 1300);

    const snap = t.snapshot(base + 2000);
    expect(snap.samples.wsAbnormalClosed).toBe(2);
    expect(snap.wsDisconnectRatePct).toBe(20);
  });

  it('preserves firstHandAfterThawMs across >64 subsequent hands without re-observing', () => {
    const t = new PlayerExperienceTelemetry();
    const t0 = 1_700_000_000_000;
    t.observeThawStarted(t0);
    t.recordHandDealt(t0 + 950);
    for (let i = 1; i <= 80; i++) {
      t.recordHandDealt(t0 + 2000 + i * 1000);
    }
    expect(t.snapshot(t0 + 90_000).firstHandAfterThawMs).toBe(950);
  });
});
