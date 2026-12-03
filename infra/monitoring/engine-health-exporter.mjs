#!/usr/bin/env node
/**
 * Read-only Prometheus exporter for Club Arena engine `/health` Wave D-G
 * telemetry (`playerExperience` and `bootPhases.dealerReadyMs`).
 *
 * Bridges JSON fields published on `/health` into Prometheus gauges so
 * Alertmanager rules and Grafana dashboards observe live player experience
 * and boot duration without touching `/metrics` or waiting on a new engine
 * image build. Unobserved (`null`) fields emit `-1` (the repo's established
 * unobserved-gauge sentinel, never fabricating `0`).
 *
 * Zero external dependencies — runs directly under Node 22 slim.
 */
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pathToFileURL } from 'node:url';

const DEFAULT_PORT = 9108;
const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_HEALTH_URL = 'http://host.docker.internal:8080/health';
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 2_147_483_647;

function finiteNonNegativeOrSentinel(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : -1;
}

function finiteNonNegativeOrZero(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Validate timeout values so malformed env inputs (`NaN`, negative, zero,
 * non-numeric, or > 32-bit signed int) safely fall back to `fallback` (5000ms)
 * instead of throwing `ERR_OUT_OF_RANGE` in Node 22.
 */
export function normalizeTimeoutMs(raw, fallback = DEFAULT_TIMEOUT_MS) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && raw.trim() === '') return fallback;
  const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_TIMEOUT_MS) {
    return fallback;
  }
  const intMs = Math.floor(parsed);
  return intMs > 0 ? intMs : fallback;
}

function normalizePort(raw, fallback = DEFAULT_PORT) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && raw.trim() === '') return fallback;
  const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

function extractEngineUptimeSeconds(health, nowMs = Date.now()) {
  if (!health || typeof health !== 'object') return -1;
  if (typeof health.uptime === 'number' && Number.isFinite(health.uptime) && health.uptime >= 0) {
    return health.uptime;
  }
  const startedRaw =
    health.bootPhases?.processStartedAt ?? health.processStartedAt ?? health.engineStartedAt;
  if (typeof startedRaw === 'number' && Number.isFinite(startedRaw) && startedRaw > 0) {
    return Math.max(0, Math.floor((nowMs - startedRaw) / 1000));
  }
  if (typeof startedRaw === 'string' && startedRaw.trim() !== '') {
    const startedMs = Date.parse(startedRaw);
    if (Number.isFinite(startedMs)) {
      return Math.max(0, Math.floor((nowMs - startedMs) / 1000));
    }
  }
  return -1;
}

function extractHorseAuthorityUnexpectedRefusals(health) {
  const summary = health && typeof health === 'object' ? health.horseAuthoritySummary : null;
  if (!summary || typeof summary !== 'object') return -1;
  if (
    typeof summary.unexpectedRefusalCount === 'number' &&
    Number.isFinite(summary.unexpectedRefusalCount) &&
    summary.unexpectedRefusalCount >= 0
  ) {
    return summary.unexpectedRefusalCount;
  }
  if (Array.isArray(summary.unexpectedRefusals)) {
    return summary.unexpectedRefusals.length;
  }
  return -1;
}

/**
 * Render Prometheus text exposition (0.0.4) from an engine `/health` snapshot.
 * Never fabricates `0` for `null` / missing latency or rate fields: emits `-1`
 * sentinel so Prometheus always sees the series while `> threshold` rules
 * ignore unobserved states and Grafana `>= 0` queries render clean gaps.
 * Sample-count gauges default to `0` when absent/unobserved so minimum-sample
 * alert guards stay fail-closed.
 */
export function renderHealthMetrics(health, scrapeOk, nowMs = Date.now()) {
  const ok = scrapeOk ? 1 : 0;
  const h = health && typeof health === 'object' ? health : null;
  const pe = h ? h.playerExperience : null;
  const bp = h ? h.bootPhases : null;
  const perf = h ? h.performance : null;
  const eld = h ? h.eventLoopDelay : null;
  const mem = h ? h.memory : null;

  const reconnectP95Ms = ok ? finiteNonNegativeOrSentinel(pe?.reconnectP95Ms) : -1;
  const firstHandAfterThawMs = ok ? finiteNonNegativeOrSentinel(pe?.firstHandAfterThawMs) : -1;
  const wsDisconnectRatePct = ok ? finiteNonNegativeOrSentinel(pe?.wsDisconnectRatePct) : -1;
  const wsClosedSamples = ok ? finiteNonNegativeOrZero(pe?.samples?.wsClosed) : 0;
  const reconnectSamples = ok ? finiteNonNegativeOrZero(pe?.samples?.reconnects) : 0;
  const dealerReadyMs = ok ? finiteNonNegativeOrSentinel(bp?.dealerReadyMs) : -1;
  const uptimeSeconds = ok ? extractEngineUptimeSeconds(h, nowMs) : -1;
  const actionProcessingAvgMs = ok ? finiteNonNegativeOrSentinel(perf?.avgActionProcessingMs) : -1;
  const broadcastAvgMs = ok ? finiteNonNegativeOrSentinel(perf?.avgBroadcastMs) : -1;
  const eventLoopRecentP99Ms = ok ? finiteNonNegativeOrSentinel(eld?.recentWindow?.p99Ms) : -1;
  const horseAuthorityUnexpectedRefusals = ok ? extractHorseAuthorityUnexpectedRefusals(h) : -1;
  const unattributedNonHeapMb = ok ? finiteNonNegativeOrSentinel(mem?.unattributedNonHeapMb) : -1;

  return [
    '# HELP poker_health_exporter_scrape_ok 1 when engine /health returned valid JSON on this scrape, 0 otherwise',
    '# TYPE poker_health_exporter_scrape_ok gauge',
    `poker_health_exporter_scrape_ok ${ok}`,
    '# HELP poker_player_experience_reconnect_p95_ms Rolling 5m p95 WebSocket reconnect handshake latency in ms (-1 when unobserved)',
    '# TYPE poker_player_experience_reconnect_p95_ms gauge',
    `poker_player_experience_reconnect_p95_ms ${reconnectP95Ms}`,
    '# HELP poker_player_experience_first_hand_after_thaw_ms Elapsed ms from maintenance thaw start to first hand dealt (-1 before first thaw/hand)',
    '# TYPE poker_player_experience_first_hand_after_thaw_ms gauge',
    `poker_player_experience_first_hand_after_thaw_ms ${firstHandAfterThawMs}`,
    '# HELP poker_player_experience_ws_disconnect_rate_pct Rolling 5m abnormal WebSocket close rate percentage (-1 when unobserved)',
    '# TYPE poker_player_experience_ws_disconnect_rate_pct gauge',
    `poker_player_experience_ws_disconnect_rate_pct ${wsDisconnectRatePct}`,
    '# HELP poker_player_experience_ws_closed_samples Rolling 5m WebSocket close sample count observed by /health.playerExperience.samples.wsClosed',
    '# TYPE poker_player_experience_ws_closed_samples gauge',
    `poker_player_experience_ws_closed_samples ${wsClosedSamples}`,
    '# HELP poker_player_experience_reconnect_samples Rolling 5m WebSocket reconnect handshake sample count observed by /health.playerExperience.samples.reconnects',
    '# TYPE poker_player_experience_reconnect_samples gauge',
    `poker_player_experience_reconnect_samples ${reconnectSamples}`,
    '# HELP poker_boot_dealer_ready_ms Milliseconds from process start until dealerPrerequisitesReady opened (-1 until ready)',
    '# TYPE poker_boot_dealer_ready_ms gauge',
    `poker_boot_dealer_ready_ms ${dealerReadyMs}`,
    '# HELP poker_engine_uptime_seconds Club Arena engine process uptime in seconds derived from /health.uptime or processStartedAt (-1 when unobserved)',
    '# TYPE poker_engine_uptime_seconds gauge',
    `poker_engine_uptime_seconds ${uptimeSeconds}`,
    '# HELP poker_engine_action_processing_avg_ms Average action processing latency in ms from /health.performance.avgActionProcessingMs (-1 when unobserved)',
    '# TYPE poker_engine_action_processing_avg_ms gauge',
    `poker_engine_action_processing_avg_ms ${actionProcessingAvgMs}`,
    '# HELP poker_engine_broadcast_avg_ms Average table broadcast latency in ms from /health.performance.avgBroadcastMs (-1 when unobserved)',
    '# TYPE poker_engine_broadcast_avg_ms gauge',
    `poker_engine_broadcast_avg_ms ${broadcastAvgMs}`,
    '# HELP poker_event_loop_recent_p99_ms Rolling 60s p99 main event-loop delay in ms from /health.eventLoopDelay.recentWindow.p99Ms (-1 when unobserved)',
    '# TYPE poker_event_loop_recent_p99_ms gauge',
    `poker_event_loop_recent_p99_ms ${eventLoopRecentP99Ms}`,
    '# HELP poker_horse_authority_unexpected_refusals Count of unexpected Horse upgrade authority refusals from /health.horseAuthoritySummary (-1 when unobserved)',
    '# TYPE poker_horse_authority_unexpected_refusals gauge',
    `poker_horse_authority_unexpected_refusals ${horseAuthorityUnexpectedRefusals}`,
    '# HELP poker_memory_unattributed_non_heap_mb Unattributed non-heap RSS in MB from /health.memory.unattributedNonHeapMb (-1 when unobserved)',
    '# TYPE poker_memory_unattributed_non_heap_mb gauge',
    `poker_memory_unattributed_non_heap_mb ${unattributedNonHeapMb}`,
    '',
  ].join('\n');
}

export async function scrapeEngineHealth(
  healthUrl = process.env.ENGINE_HEALTH_URL || DEFAULT_HEALTH_URL,
  timeoutMs = process.env.ENGINE_HEALTH_TIMEOUT_MS
) {
  const effectiveTimeoutMs = normalizeTimeoutMs(timeoutMs, DEFAULT_TIMEOUT_MS);
  return new Promise((resolvePromise) => {
    let parsed;
    try {
      parsed = new URL(healthUrl);
    } catch {
      resolvePromise({ ok: false, health: null });
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      resolvePromise({ ok: false, health: null });
      return;
    }
    const requester = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    const controller = new AbortController();
    let settled = false;
    let req = null;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolvePromise(result);
    };
    const deadline = setTimeout(() => {
      controller.abort(new Error('health scrape wall-clock deadline exceeded'));
      if (req && !req.destroyed) req.destroy();
      done({ ok: false, health: null });
    }, effectiveTimeoutMs);
    deadline.unref?.();

    try {
      req = requester(
        parsed,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
          timeout: effectiveTimeoutMs,
        },
        (res) => {
          let ended = false;
          res.on('error', () => {
            if (req && !req.destroyed) req.destroy();
            done({ ok: false, health: null });
          });
          res.on('aborted', () => {
            done({ ok: false, health: null });
          });
          res.on('close', () => {
            if (!ended) {
              done({ ok: false, health: null });
            }
          });
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            res.resume();
            done({ ok: false, health: null });
            return;
          }
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            raw += chunk;
            if (raw.length > 4 * 1024 * 1024) {
              controller.abort(new Error('health payload exceeded 4MiB'));
              if (req && !req.destroyed) req.destroy();
              done({ ok: false, health: null });
            }
          });
          res.on('end', () => {
            ended = true;
            if (!res.complete) {
              done({ ok: false, health: null });
              return;
            }
            try {
              const body = JSON.parse(raw);
              if (!body || typeof body !== 'object' || Array.isArray(body)) {
                done({ ok: false, health: null });
                return;
              }
              done({ ok: true, health: body });
            } catch {
              done({ ok: false, health: null });
            }
          });
        }
      );
    } catch {
      done({ ok: false, health: null });
      return;
    }

    req.on('timeout', () => {
      controller.abort(new Error('health scrape socket idle timeout'));
      if (!req.destroyed) req.destroy();
      done({ ok: false, health: null });
    });
    req.on('error', () => done({ ok: false, health: null }));
    req.end();
  });
}

export function createHealthExporterServer({
  healthUrl = process.env.ENGINE_HEALTH_URL || DEFAULT_HEALTH_URL,
  timeoutMs = process.env.ENGINE_HEALTH_TIMEOUT_MS,
} = {}) {
  const effectiveTimeoutMs = normalizeTimeoutMs(timeoutMs, DEFAULT_TIMEOUT_MS);
  return createServer(async (req, res) => {
    try {
      const rawUrl = typeof req.url === 'string' ? req.url : '/';
      const urlPath = rawUrl.split('?')[0];
      if (urlPath === '/healthz' || urlPath === '/') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('ok\n');
        return;
      }
      if (urlPath === '/metrics') {
        const { ok, health } = await scrapeEngineHealth(healthUrl, effectiveTimeoutMs);
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
        res.end(renderHealthMetrics(health, ok));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found\n');
    } catch {
      if (!res.writableEnded && !res.destroyed) {
        try {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          }
          res.end('internal error\n');
        } catch {
          // Ignore secondary errors on already-closed response sockets.
        }
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = normalizePort(process.env.EXPORTER_PORT, DEFAULT_PORT);
  const host = process.env.EXPORTER_HOST || DEFAULT_HOST;
  const server = createHealthExporterServer();
  server.listen(port, host, () => {
    console.log(`[engine-health-exporter] listening on ${host}:${port}`);
  });
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(1), 5000).unref();
    });
  }
}
