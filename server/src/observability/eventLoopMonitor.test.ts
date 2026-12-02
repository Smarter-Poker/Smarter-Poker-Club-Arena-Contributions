import { describe, expect, it } from 'vitest';
import {
  EVENT_LOOP_RECENT_WINDOW_MS,
  resetEventLoopMonitor,
  snapshotEventLoopDelay,
  startEventLoopMonitor,
} from './eventLoopMonitor.js';

describe('eventLoopMonitor', () => {
  it('samples non-negative event-loop delay percentiles in milliseconds', async () => {
    startEventLoopMonitor();
    resetEventLoopMonitor();
    await new Promise((r) => setTimeout(r, 45));
    const snap = snapshotEventLoopDelay();
    expect(snap.p50Ms).toBeGreaterThanOrEqual(0);
    expect(snap.p95Ms).toBeGreaterThanOrEqual(snap.p50Ms);
    expect(snap.p99Ms).toBeGreaterThanOrEqual(snap.p95Ms);
    expect(snap.maxMs).toBeGreaterThanOrEqual(snap.p99Ms);
    expect(snap.sampleCount).toBeGreaterThan(0);
    expect(snap.recentWindow.windowMs).toBe(EVENT_LOOP_RECENT_WINDOW_MS);
    expect(snap.recentWindow.sampleCount).toBeGreaterThan(0);
    expect(snap.recentWindow.maxMs).toBeGreaterThanOrEqual(snap.recentWindow.p99Ms);
  });

  it('rotates recentWindow after EVENT_LOOP_RECENT_WINDOW_MS while preserving all-time sampleCount', async () => {
    const t0 = 1_700_000_000_000;
    startEventLoopMonitor();
    resetEventLoopMonitor(t0);
    await new Promise((r) => setTimeout(r, 45));
    const before = snapshotEventLoopDelay(t0 + 1_000);
    expect(before.sampleCount).toBeGreaterThan(0);
    expect(before.recentWindow.sampleCount).toBeGreaterThan(0);
    expect(before.recentWindow.ageMs).toBe(1_000);

    // Crossing the rolling window boundary resets recentWindow without clearing all-time history
    const rotated = snapshotEventLoopDelay(t0 + EVENT_LOOP_RECENT_WINDOW_MS + 10);
    expect(rotated.sampleCount).toBeGreaterThanOrEqual(before.sampleCount);
    expect(rotated.recentWindow.ageMs).toBe(0);
    expect(rotated.recentWindow.sampleCount).toBe(0);
  });
});
