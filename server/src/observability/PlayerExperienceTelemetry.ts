/**
 * ═══════════════════════════════════════════════════════════════════════════
 * FIRST-PARTY PLAYER-EXPERIENCE CUTOVER TELEMETRY (/health, read-only)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Supplies real, bounded O(1)-memory measurements for the three
 * `playerExperience` fields consumed by `scripts/release/post-cutover-baseline-diff.py`:
 *   - `reconnectP95Ms`: p95 WebSocket upgrade/connect handshake latency (ms)
 *     across a rolling 5-minute window (fixed 512-sample typed-array ring).
 *   - `firstHandAfterThawMs`: elapsed ms from maintenance resume-wave start
 *     (`maintenance.resumeWaves.startedAt` / thaw completion) to the first
 *     `hand_started` event dealt after that thaw.
 *   - `wsDisconnectRatePct`: rolling 5-minute abnormal WebSocket close rate %
 *     (30 x 10 s typed-array buckets; normal close codes 1000/1001/1012/4401/
 *     4403/4404/4426 and graceful server shutdown are excluded from abnormal).
 *
 * DESIGN INVARIANTS
 * - Zero per-event heap allocation: fixed Float64Array / Uint32Array buffers.
 * - Clean `null` before any real sample exists — never fabricates stub zeros.
 * - Read-only diagnostic: never throws, never mutates routing readiness.
 */

export const PLAYER_EXPERIENCE_WINDOW_MS = 5 * 60_000;
export const PLAYER_EXPERIENCE_BUCKET_MS = 10_000;
export const PLAYER_EXPERIENCE_BUCKET_COUNT =
  PLAYER_EXPERIENCE_WINDOW_MS / PLAYER_EXPERIENCE_BUCKET_MS;
export const RECONNECT_SAMPLE_CAPACITY = 512;
export const HAND_DEAL_RING_CAPACITY = 64;

/**
 * WebSocket close codes that represent intentional/expected lifecycle endings
 * rather than abnormal transport drops or backpressure evictions.
 */
const NORMAL_WS_CLOSE_CODES = new Set<number>([
  1000, // Normal Closure
  1001, // Going Away (tab navigation / graceful shutdown)
  1012, // Service Restart (rolling handoff)
  4401, // Unauthorized / session revoked
  4403, // Forbidden / IP restriction
  4404, // Table or Lightning session ended
  4426, // Protocol upgrade required
]);

export function isAbnormalWsCloseCode(code: number | undefined | null): boolean {
  if (typeof code !== 'number' || !Number.isFinite(code)) return true;
  return !NORMAL_WS_CLOSE_CODES.has(code);
}

export interface PlayerExperienceSnapshot {
  readonly reconnectP95Ms: number | null;
  readonly firstHandAfterThawMs: number | null;
  readonly wsDisconnectRatePct: number | null;
  readonly windowMs: number;
  readonly samples: {
    readonly reconnects: number;
    readonly wsOpened: number;
    readonly wsClosed: number;
    readonly wsAbnormalClosed: number;
    readonly wsActive: number;
  };
}

export class PlayerExperienceTelemetry {
  // Fixed-size ring buffer for WS connect/reconnect handshake durations (ms).
  private readonly reconnectDurationsMs = new Float64Array(RECONNECT_SAMPLE_CAPACITY);
  private readonly reconnectTimestampsMs = new Float64Array(RECONNECT_SAMPLE_CAPACITY);
  private reconnectCursor = 0;
  private reconnectFilled = 0;

  // Rolling 5-minute 10-second buckets for WS opens/closes/abnormal closes.
  private readonly bucketStartMs = new Float64Array(PLAYER_EXPERIENCE_BUCKET_COUNT);
  private readonly bucketOpened = new Uint32Array(PLAYER_EXPERIENCE_BUCKET_COUNT);
  private readonly bucketClosed = new Uint32Array(PLAYER_EXPERIENCE_BUCKET_COUNT);
  private readonly bucketAbnormalClosed = new Uint32Array(PLAYER_EXPERIENCE_BUCKET_COUNT);
  private activeWsConnections = 0;

  // Fixed-size ring of recent `hand_started` epoch timestamps so thaw-to-first-hand
  // measurement stays accurate even when a hand deals milliseconds before
  // `observeThawStarted` reads `maintenance.resumeWaves.startedAt`.
  private readonly recentHandTimestampsMs = new Float64Array(HAND_DEAL_RING_CAPACITY);
  private handCursor = 0;
  private handFilled = 0;
  private lastObservedThawStartedAtMs: number | null = null;
  private pendingThawStartedAtMs: number | null = null;
  private lastFirstHandAfterThawMs: number | null = null;

  private ensureBucket(nowMs: number): number {
    const start = Math.floor(nowMs / PLAYER_EXPERIENCE_BUCKET_MS) * PLAYER_EXPERIENCE_BUCKET_MS;
    const idx =
      ((Math.floor(start / PLAYER_EXPERIENCE_BUCKET_MS) % PLAYER_EXPERIENCE_BUCKET_COUNT) +
        PLAYER_EXPERIENCE_BUCKET_COUNT) %
      PLAYER_EXPERIENCE_BUCKET_COUNT;
    if (this.bucketStartMs[idx] !== start) {
      this.bucketStartMs[idx] = start;
      this.bucketOpened[idx] = 0;
      this.bucketClosed[idx] = 0;
      this.bucketAbnormalClosed[idx] = 0;
    }
    return idx;
  }

  /** Record a completed WebSocket upgrade/connect and optional handshake duration in ms. */
  recordWsConnected(handshakeDurationMs?: number, nowMs: number = Date.now()): void {
    if (!Number.isFinite(nowMs)) return;
    const idx = this.ensureBucket(nowMs);
    this.bucketOpened[idx] += 1;
    this.activeWsConnections += 1;
    if (handshakeDurationMs !== undefined) {
      this.recordReconnectLatency(handshakeDurationMs, nowMs);
    }
  }

  /** Record a WebSocket connect/reconnect handshake duration in ms without double-counting connection opens. */
  recordReconnectLatency(handshakeDurationMs: number, nowMs: number = Date.now()): void {
    if (
      !Number.isFinite(nowMs) ||
      typeof handshakeDurationMs !== 'number' ||
      !Number.isFinite(handshakeDurationMs) ||
      handshakeDurationMs < 0
    ) {
      return;
    }
    this.reconnectDurationsMs[this.reconnectCursor] = handshakeDurationMs;
    this.reconnectTimestampsMs[this.reconnectCursor] = nowMs;
    this.reconnectCursor = (this.reconnectCursor + 1) % RECONNECT_SAMPLE_CAPACITY;
    if (this.reconnectFilled < RECONNECT_SAMPLE_CAPACITY) this.reconnectFilled += 1;
  }

  /** Record a WebSocket close/error event with its close code or explicit abnormal flag. */
  recordWsClosed(
    opts: { code?: number | null; abnormal?: boolean; gracefulShutdown?: boolean } = {},
    nowMs: number = Date.now()
  ): void {
    if (!Number.isFinite(nowMs)) return;
    const idx = this.ensureBucket(nowMs);
    this.bucketClosed[idx] += 1;
    if (this.activeWsConnections > 0) this.activeWsConnections -= 1;
    const isAbnormal = opts.gracefulShutdown
      ? false
      : typeof opts.abnormal === 'boolean'
        ? opts.abnormal
        : isAbnormalWsCloseCode(opts.code);
    if (isAbnormal) {
      this.bucketAbnormalClosed[idx] += 1;
    }
  }

  /** Observe the start timestamp (epoch ms) of a maintenance thaw / resume wave. */
  observeThawStarted(thawStartedAtMs: number): void {
    if (!Number.isFinite(thawStartedAtMs) || thawStartedAtMs <= 0) return;
    if (
      this.lastObservedThawStartedAtMs !== null &&
      thawStartedAtMs <= this.lastObservedThawStartedAtMs
    ) {
      return;
    }
    this.lastObservedThawStartedAtMs = thawStartedAtMs;
    // Check if a hand was already dealt at or after thawStartedAtMs before this observation.
    let earliestPostThawHandMs: number | null = null;
    for (let i = 0; i < this.handFilled; i += 1) {
      const ts = this.recentHandTimestampsMs[i];
      if (ts >= thawStartedAtMs) {
        if (earliestPostThawHandMs === null || ts < earliestPostThawHandMs) {
          earliestPostThawHandMs = ts;
        }
      }
    }
    if (earliestPostThawHandMs !== null) {
      this.pendingThawStartedAtMs = null;
      this.lastFirstHandAfterThawMs = Math.round(
        Math.max(0, earliestPostThawHandMs - thawStartedAtMs)
      );
    } else {
      this.pendingThawStartedAtMs = thawStartedAtMs;
      this.lastFirstHandAfterThawMs = null;
    }
  }

  /** Record a dealt hand (`hand_started` event) at epoch ms `nowMs`. */
  recordHandDealt(nowMs: number = Date.now()): void {
    if (!Number.isFinite(nowMs) || nowMs <= 0) return;
    this.recentHandTimestampsMs[this.handCursor] = nowMs;
    this.handCursor = (this.handCursor + 1) % HAND_DEAL_RING_CAPACITY;
    if (this.handFilled < HAND_DEAL_RING_CAPACITY) this.handFilled += 1;

    if (this.pendingThawStartedAtMs !== null && nowMs >= this.pendingThawStartedAtMs) {
      this.lastFirstHandAfterThawMs = Math.round(Math.max(0, nowMs - this.pendingThawStartedAtMs));
      this.pendingThawStartedAtMs = null;
    }
  }

  /** Compute a compact read-only snapshot for GET /health. */
  snapshot(nowMs: number = Date.now()): PlayerExperienceSnapshot {
    const cutoffMs = nowMs - PLAYER_EXPERIENCE_WINDOW_MS;

    // 1. Reconnect p95 latency (ms) within the rolling 5-minute window.
    const recentReconnects: number[] = [];
    for (let i = 0; i < this.reconnectFilled; i += 1) {
      if (this.reconnectTimestampsMs[i] >= cutoffMs) {
        recentReconnects.push(this.reconnectDurationsMs[i]);
      }
    }
    let reconnectP95Ms: number | null = null;
    if (recentReconnects.length > 0) {
      recentReconnects.sort((a, b) => a - b);
      const p95Idx = Math.min(
        recentReconnects.length - 1,
        Math.max(0, Math.ceil(recentReconnects.length * 0.95) - 1)
      );
      reconnectP95Ms = Math.round(recentReconnects[p95Idx] * 100) / 100;
    }

    // 2. Rolling 5-minute WS abnormal disconnect rate %.
    let wsOpened = 0;
    let wsClosed = 0;
    let wsAbnormalClosed = 0;
    for (let i = 0; i < PLAYER_EXPERIENCE_BUCKET_COUNT; i += 1) {
      const start = this.bucketStartMs[i];
      if (start > 0 && start + PLAYER_EXPERIENCE_BUCKET_MS > cutoffMs) {
        wsOpened += this.bucketOpened[i];
        wsClosed += this.bucketClosed[i];
        wsAbnormalClosed += this.bucketAbnormalClosed[i];
      }
    }
    const denominator = Math.max(wsOpened, this.activeWsConnections + wsClosed);
    const wsDisconnectRatePct =
      denominator > 0
        ? Math.round(Math.min(100, Math.max(0, (wsAbnormalClosed / denominator) * 100)) * 100) / 100
        : null;

    return {
      reconnectP95Ms,
      firstHandAfterThawMs: this.lastFirstHandAfterThawMs,
      wsDisconnectRatePct,
      windowMs: PLAYER_EXPERIENCE_WINDOW_MS,
      samples: {
        reconnects: recentReconnects.length,
        wsOpened,
        wsClosed,
        wsAbnormalClosed,
        wsActive: this.activeWsConnections,
      },
    };
  }

  /** Reset all counters and ring buffers (tests only). */
  reset(): void {
    this.reconnectDurationsMs.fill(0);
    this.reconnectTimestampsMs.fill(0);
    this.reconnectCursor = 0;
    this.reconnectFilled = 0;
    this.bucketStartMs.fill(0);
    this.bucketOpened.fill(0);
    this.bucketClosed.fill(0);
    this.bucketAbnormalClosed.fill(0);
    this.activeWsConnections = 0;
    this.recentHandTimestampsMs.fill(0);
    this.handCursor = 0;
    this.handFilled = 0;
    this.lastObservedThawStartedAtMs = null;
    this.pendingThawStartedAtMs = null;
    this.lastFirstHandAfterThawMs = null;
  }
}

export const playerExperienceTelemetry = new PlayerExperienceTelemetry();

export function __resetPlayerExperienceTelemetry(): void {
  playerExperienceTelemetry.reset();
}
