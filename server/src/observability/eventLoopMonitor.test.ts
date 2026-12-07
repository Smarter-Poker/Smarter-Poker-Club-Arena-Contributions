import { afterEach, describe, expect, it } from 'vitest';
import {
  EVENT_LOOP_RECENT_WINDOW_MS,
  resetEventLoopMonitor,
  snapshotEventLoopDelay,
  startEventLoopMonitor,
  stopEventLoopMonitor,
} from './eventLoopMonitor.js';

afterEach(() => {
  stopEventLoopMonitor();
});

/**
 * Waits until the monitor has really recorded a sample, instead of sleeping a
 * fixed 45 ms and hoping. The histograms sample every 20 ms, so 45 ms left
 * room for two samples at best; on a starved CI runner none landed and engine
 * prequalification failed on "expected 0 to be greater than 0" (run
 * 47747482170, 2026-12-06). `now` must be the instant the live window began,
 * so polling never rotates a window; with a fake clock the live window is the
 * one whose age is 0, which tells it apart from a retained completed window.
 */
async function sampled(now?: number): Promise<void> {
  // 250 polls of 20 ms is a 5 s ceiling, counted so the test reads no clock.
  for (let poll = 0; poll < 250; poll++) {
    await new Promise((r) => setTimeout(r, 20));
    const snap = snapshotEventLoopDelay(now);
    const live =
      snap.recentWindow.sampleCount > 0 && (now === undefined || snap.recentWindow.ageMs === 0);
    if (snap.sampleCount > 0 && live) return;
  }
}

describe('eventLoopMonitor', () => {
  it('samples non-negative event-loop delay percentiles in milliseconds', async () => {
    startEventLoopMonitor();
    resetEventLoopMonitor();
    await sampled();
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

  it('double-buffers recentWindow across >=60s boundaries so slow pollers never see wiped zeroes', async () => {
    const t0 = 1_700_000_000_000;
    startEventLoopMonitor({ now: t0 });
    resetEventLoopMonitor(t0);
    await sampled(t0);
    const before = snapshotEventLoopDelay(t0 + 1_000);
    expect(before.sampleCount).toBeGreaterThan(0);
    expect(before.recentWindow.sampleCount).toBeGreaterThan(0);
    expect(before.recentWindow.ageMs).toBe(1_000);

    // Crossing the rolling window boundary snapshots the completed window before resetting
    // the active histogram, so >=60s pollers and 20s Docker scrapes never read wiped zeroes.
    const tBoundary = t0 + EVENT_LOOP_RECENT_WINDOW_MS + 10;
    const rotated = snapshotEventLoopDelay(tBoundary);
    expect(rotated.sampleCount).toBeGreaterThanOrEqual(before.sampleCount);
    expect(rotated.recentWindow.sampleCount).toBeGreaterThanOrEqual(
      before.recentWindow.sampleCount
    );
    expect(rotated.recentWindow.ageMs).toBe(EVENT_LOOP_RECENT_WINDOW_MS + 10);

    // Once new samples accumulate in the fresh window, recentWindow switches to the live window.
    await sampled(tBoundary);
    const liveNewWindow = snapshotEventLoopDelay(tBoundary + 500);
    expect(liveNewWindow.recentWindow.sampleCount).toBeGreaterThan(0);
    expect(liveNewWindow.recentWindow.ageMs).toBe(500);

    // A second >=60s poll still gets a non-zero completed window instead of zeroes.
    const secondBoundary = snapshotEventLoopDelay(tBoundary + EVENT_LOOP_RECENT_WINDOW_MS + 500);
    expect(secondBoundary.recentWindow.sampleCount).toBeGreaterThan(0);
    expect(secondBoundary.recentWindow.ageMs).toBe(EVENT_LOOP_RECENT_WINDOW_MS + 500);
  });

  it('clears cold-boot spikes on dealer-ready startEventLoopMonitor while supporting standby idempotent start and stop', async () => {
    const t0 = 1_700_000_100_000;
    // Cold-boot /health scrape lazily starts histograms.
    snapshotEventLoopDelay(t0);
    await sampled(t0);
    const duringBoot = snapshotEventLoopDelay(t0 + 50);
    expect(duringBoot.sampleCount).toBeGreaterThan(0);

    // Standby idempotent start preserves existing samples.
    startEventLoopMonitor({ reset: false, now: t0 + 60 });
    expect(snapshotEventLoopDelay(t0 + 60).sampleCount).toBeGreaterThanOrEqual(
      duringBoot.sampleCount
    );

    // Dealer-ready start resets accumulated cold-boot samples cleanly.
    startEventLoopMonitor({ reset: true, now: t0 + 100 });
    const rightAfterReady = snapshotEventLoopDelay(t0 + 100);
    expect(rightAfterReady.sampleCount).toBe(0);
    expect(rightAfterReady.recentWindow.sampleCount).toBe(0);

    await sampled(t0 + 100);
    expect(snapshotEventLoopDelay(t0 + 150).sampleCount).toBeGreaterThan(0);

    // Stopping disables histograms cleanly and allows fresh restart.
    stopEventLoopMonitor();
    startEventLoopMonitor({ now: t0 + 200 });
    await sampled(t0 + 200);
    expect(snapshotEventLoopDelay(t0 + 250).sampleCount).toBeGreaterThan(0);
  });
});
