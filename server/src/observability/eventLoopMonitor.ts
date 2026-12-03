/**
 * Lightweight Node.js event-loop delay monitor (2026-11-21, Wave H rolling window).
 *
 * Exposes all-time p50/p95/p99/max event-loop delay in milliseconds on `/health`
 * PLUS a bounded 60-second rolling `recentWindow` so operators can immediately
 * distinguish live steady-state event-loop pauses from a one-time cold-boot spike
 * or PostgreSQL latency whenever `nextHandGap` or action latency spikes.
 */
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';

export const EVENT_LOOP_RECENT_WINDOW_MS = 60_000;

export interface EventLoopDelayWindowSnapshot {
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  sampleCount: number;
  windowMs: number;
  ageMs: number;
}

export interface EventLoopDelaySnapshot {
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  sampleCount: number;
  recentWindow: EventLoopDelayWindowSnapshot;
}

const NS_PER_MS = 1_000_000;
let histogram: IntervalHistogram | null = null;
let recentHistogram: IntervalHistogram | null = null;
let recentWindowStartedAtMs = 0;
let lastCompletedWindow: EventLoopDelayWindowSnapshot | null = null;

function buildWindowSnapshot(
  hist: IntervalHistogram,
  ageMs: number
): EventLoopDelayWindowSnapshot {
  return {
    p50Ms: toMs(hist.percentile(50)),
    p95Ms: toMs(hist.percentile(95)),
    p99Ms: toMs(hist.percentile(99)),
    maxMs: toMs(hist.max),
    sampleCount: hist.count,
    windowMs: EVENT_LOOP_RECENT_WINDOW_MS,
    ageMs: Math.max(0, ageMs),
  };
}

function ensureHistograms(now = Date.now()): {
  allTime: IntervalHistogram;
  recent: IntervalHistogram;
} {
  if (!histogram) {
    histogram = monitorEventLoopDelay({ resolution: 20 });
    histogram.enable();
  }
  if (!recentHistogram) {
    recentHistogram = monitorEventLoopDelay({ resolution: 20 });
    recentHistogram.enable();
    recentWindowStartedAtMs = now;
    lastCompletedWindow = null;
  } else if (now < recentWindowStartedAtMs) {
    // Guard against backward wall-clock adjustments.
    recentWindowStartedAtMs = now;
  } else if (now - recentWindowStartedAtMs >= EVENT_LOOP_RECENT_WINDOW_MS) {
    // Double-buffer rotation: preserve the completed window snapshot before
    // resetting the active histogram so >=60s pollers and 20s Docker scrapes
    // never read wiped zeroes right across the boundary.
    const elapsedMs = now - recentWindowStartedAtMs;
    if (recentHistogram.count > 0) {
      lastCompletedWindow = buildWindowSnapshot(recentHistogram, elapsedMs);
    } else if (elapsedMs >= EVENT_LOOP_RECENT_WINDOW_MS * 2) {
      lastCompletedWindow = null;
    }
    recentHistogram.reset();
    recentWindowStartedAtMs = now;
  }
  return { allTime: histogram, recent: recentHistogram };
}

function toMs(ns: number): number {
  if (!Number.isFinite(ns) || ns <= 0) return 0;
  return Math.round((ns / NS_PER_MS) * 100) / 100;
}

export interface StartEventLoopMonitorOptions {
  /**
   * When true (default), resets already-running histograms to clear cold-boot
   * hydration spikes (e.g. when called on dealer readiness after earlier
   * `/health` scrapes lazily enabled the monitor). Pass `false` for an
   * idempotent standby/startup enable that preserves accumulated samples.
   */
  reset?: boolean;
  now?: number;
}

export function startEventLoopMonitor(options: StartEventLoopMonitorOptions = {}): void {
  const now = options.now ?? Date.now();
  const shouldReset = options.reset ?? true;
  const alreadyRunning = histogram !== null || recentHistogram !== null;
  ensureHistograms(now);
  if (shouldReset && alreadyRunning) {
    resetEventLoopMonitor(now);
  }
}

export function stopEventLoopMonitor(): void {
  if (histogram) {
    histogram.disable();
    histogram = null;
  }
  if (recentHistogram) {
    recentHistogram.disable();
    recentHistogram = null;
  }
  recentWindowStartedAtMs = 0;
  lastCompletedWindow = null;
}

export function snapshotEventLoopDelay(now = Date.now()): EventLoopDelaySnapshot {
  const { allTime, recent } = ensureHistograms(now);
  const activeAgeMs = Math.max(0, now - recentWindowStartedAtMs);
  const recentWindow =
    recent.count > 0
      ? buildWindowSnapshot(recent, activeAgeMs)
      : lastCompletedWindow
        ? { ...lastCompletedWindow }
        : buildWindowSnapshot(recent, activeAgeMs);
  return {
    p50Ms: toMs(allTime.percentile(50)),
    p95Ms: toMs(allTime.percentile(95)),
    p99Ms: toMs(allTime.percentile(99)),
    maxMs: toMs(allTime.max),
    sampleCount: allTime.count,
    recentWindow,
  };
}

export function resetEventLoopMonitor(now = Date.now()): void {
  if (histogram) {
    histogram.reset();
  }
  if (recentHistogram) {
    recentHistogram.reset();
    recentWindowStartedAtMs = now;
  }
  lastCompletedWindow = null;
}
