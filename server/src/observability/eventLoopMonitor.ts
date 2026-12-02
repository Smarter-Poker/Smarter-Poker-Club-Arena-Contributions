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
  } else if (now - recentWindowStartedAtMs >= EVENT_LOOP_RECENT_WINDOW_MS) {
    recentHistogram.reset();
    recentWindowStartedAtMs = now;
  }
  return { allTime: histogram, recent: recentHistogram };
}

function toMs(ns: number): number {
  if (!Number.isFinite(ns) || ns <= 0) return 0;
  return Math.round((ns / NS_PER_MS) * 100) / 100;
}

export function startEventLoopMonitor(): void {
  ensureHistograms();
}

export function snapshotEventLoopDelay(now = Date.now()): EventLoopDelaySnapshot {
  const { allTime, recent } = ensureHistograms(now);
  return {
    p50Ms: toMs(allTime.percentile(50)),
    p95Ms: toMs(allTime.percentile(95)),
    p99Ms: toMs(allTime.percentile(99)),
    maxMs: toMs(allTime.max),
    sampleCount: allTime.count,
    recentWindow: {
      p50Ms: toMs(recent.percentile(50)),
      p95Ms: toMs(recent.percentile(95)),
      p99Ms: toMs(recent.percentile(99)),
      maxMs: toMs(recent.max),
      sampleCount: recent.count,
      windowMs: EVENT_LOOP_RECENT_WINDOW_MS,
      ageMs: Math.max(0, now - recentWindowStartedAtMs),
    },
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
}
