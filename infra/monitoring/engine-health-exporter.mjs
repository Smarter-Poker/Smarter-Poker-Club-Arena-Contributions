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
const DEFAULT_TIMEOUT_MS = 3000;

function finiteNonNegativeOrSentinel(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : -1;
}

/**
 * Render Prometheus text exposition (0.0.4) from an engine `/health` snapshot.
 * Never fabricates `0` for `null` / missing fields: emits `-1` sentinel so
 * Prometheus always sees the series while `> threshold` rules ignore unobserved
 * states and Grafana `>= 0` queries render clean gaps.
 */
export function renderHealthMetrics(health, scrapeOk) {
  const ok = scrapeOk ? 1 : 0;
  const pe = health && typeof health === 'object' ? health.playerExperience : null;
  const bp = health && typeof health === 'object' ? health.bootPhases : null;

  const reconnectP95Ms = ok ? finiteNonNegativeOrSentinel(pe?.reconnectP95Ms) : -1;
  const firstHandAfterThawMs = ok ? finiteNonNegativeOrSentinel(pe?.firstHandAfterThawMs) : -1;
  const wsDisconnectRatePct = ok ? finiteNonNegativeOrSentinel(pe?.wsDisconnectRatePct) : -1;
  const dealerReadyMs = ok ? finiteNonNegativeOrSentinel(bp?.dealerReadyMs) : -1;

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
    '# HELP poker_boot_dealer_ready_ms Milliseconds from process start until dealerPrerequisitesReady opened (-1 until ready)',
    '# TYPE poker_boot_dealer_ready_ms gauge',
    `poker_boot_dealer_ready_ms ${dealerReadyMs}`,
    '',
  ].join('\n');
}

export async function scrapeEngineHealth(
  healthUrl = process.env.ENGINE_HEALTH_URL || DEFAULT_HEALTH_URL,
  timeoutMs = Number(process.env.ENGINE_HEALTH_TIMEOUT_MS || DEFAULT_TIMEOUT_MS)
) {
  return new Promise((resolvePromise) => {
    let parsed;
    try {
      parsed = new URL(healthUrl);
    } catch {
      resolvePromise({ ok: false, health: null });
      return;
    }
    const requester = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };
    const req = requester(
      parsed,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeout: timeoutMs,
      },
      (res) => {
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
            req.destroy();
            done({ ok: false, health: null });
          }
        });
        res.on('end', () => {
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
    req.on('timeout', () => {
      req.destroy();
      done({ ok: false, health: null });
    });
    req.on('error', () => done({ ok: false, health: null }));
    req.end();
  });
}

export function createHealthExporterServer({
  healthUrl = process.env.ENGINE_HEALTH_URL || DEFAULT_HEALTH_URL,
  timeoutMs = Number(process.env.ENGINE_HEALTH_TIMEOUT_MS || DEFAULT_TIMEOUT_MS),
} = {}) {
  return createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/healthz' || urlPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ok\n');
      return;
    }
    if (urlPath === '/metrics') {
      const { ok, health } = await scrapeEngineHealth(healthUrl, timeoutMs);
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(renderHealthMetrics(health, ok));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found\n');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.EXPORTER_PORT || DEFAULT_PORT);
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
