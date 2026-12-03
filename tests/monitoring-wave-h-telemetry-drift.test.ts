import { execFileSync, spawnSync } from 'node:child_process';
import { createServer, get as httpGet } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createHealthExporterServer,
  normalizeTimeoutMs,
  renderHealthMetrics,
  scrapeEngineHealth,
} from '../infra/monitoring/engine-health-exporter.mjs';
import { sliceBetween } from './helpers/sourceWindow';

function fetchLoopbackText(url: string): Promise<{ status: number; text: string }> {
  return new Promise((res, rej) => {
    const req = httpGet(url, (resp) => {
      let body = '';
      resp.setEncoding('utf8');
      resp.on('data', (chunk) => {
        body += chunk;
      });
      resp.on('end', () => res({ status: resp.statusCode ?? 0, text: body }));
    });
    req.on('error', rej);
    req.setTimeout(3000, () => req.destroy(new Error('loopback request timeout')));
  });
}

const ROOT = resolve(__dirname, '..');
const MON = resolve(ROOT, 'infra/monitoring');

const serversToClose: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!;
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

describe('Wave D-I /health telemetry exporter, alert rules, Grafana panels, and drift guard', () => {
  it('renders live playerExperience, sample counts, uptime, bootPhases, and Wave H gauges without fabricating zeros for null', () => {
    const live = renderHealthMetrics(
      {
        uptime: 420,
        playerExperience: {
          reconnectP95Ms: 142.5,
          firstHandAfterThawMs: 2810,
          wsDisconnectRatePct: 22.2,
          samples: {
            wsClosed: 9,
            reconnects: 3,
          },
        },
        bootPhases: {
          dealerReadyMs: 18450,
          processStartedAt: '2026-12-03T05:00:00.000Z',
        },
        performance: {
          avgActionProcessingMs: 14,
          avgBroadcastMs: 6,
        },
        eventLoopDelay: {
          recentWindow: {
            p99Ms: 31.25,
          },
        },
        horseAuthoritySummary: {
          unexpectedRefusalCount: 2,
        },
        memory: {
          unattributedNonHeapMb: 412,
        },
      },
      true
    );
    expect(live).toContain('poker_health_exporter_scrape_ok 1');
    expect(live).toContain('poker_player_experience_reconnect_p95_ms 142.5');
    expect(live).toContain('poker_player_experience_first_hand_after_thaw_ms 2810');
    expect(live).toContain('poker_player_experience_ws_disconnect_rate_pct 22.2');
    expect(live).toContain('poker_player_experience_ws_closed_samples 9');
    expect(live).toContain('poker_player_experience_reconnect_samples 3');
    expect(live).toContain('poker_boot_dealer_ready_ms 18450');
    expect(live).toContain('poker_engine_uptime_seconds 420');
    expect(live).toContain('poker_engine_action_processing_avg_ms 14');
    expect(live).toContain('poker_engine_broadcast_avg_ms 6');
    expect(live).toContain('poker_event_loop_recent_p99_ms 31.25');
    expect(live).toContain('poker_horse_authority_unexpected_refusals 2');
    expect(live).toContain('poker_memory_unattributed_non_heap_mb 412');

    // Fallback uptime from bootPhases.processStartedAt when top-level uptime is absent.
    const nowMs = Date.parse('2026-12-03T05:10:00.000Z');
    const startedFallback = renderHealthMetrics(
      {
        bootPhases: {
          processStartedAt: '2026-12-03T05:00:00.000Z',
          dealerReadyMs: 12000,
        },
      },
      true,
      nowMs
    );
    expect(startedFallback).toContain('poker_engine_uptime_seconds 600');
    expect(startedFallback).toContain('poker_player_experience_ws_closed_samples 0');
    expect(startedFallback).toContain('poker_player_experience_reconnect_samples 0');

    const preSample = renderHealthMetrics(
      {
        playerExperience: {
          reconnectP95Ms: null,
          firstHandAfterThawMs: null,
          wsDisconnectRatePct: null,
        },
        bootPhases: {
          dealerReadyMs: null,
        },
      },
      true
    );
    expect(preSample).toContain('poker_health_exporter_scrape_ok 1');
    expect(preSample).toContain('poker_player_experience_reconnect_p95_ms -1');
    expect(preSample).toContain('poker_player_experience_first_hand_after_thaw_ms -1');
    expect(preSample).toContain('poker_player_experience_ws_disconnect_rate_pct -1');
    expect(preSample).toContain('poker_player_experience_ws_closed_samples 0');
    expect(preSample).toContain('poker_player_experience_reconnect_samples 0');
    expect(preSample).toContain('poker_boot_dealer_ready_ms -1');
    expect(preSample).toContain('poker_engine_uptime_seconds -1');
    expect(preSample).toContain('poker_engine_action_processing_avg_ms -1');
    expect(preSample).toContain('poker_engine_broadcast_avg_ms -1');
    expect(preSample).toContain('poker_event_loop_recent_p99_ms -1');
    expect(preSample).toContain('poker_horse_authority_unexpected_refusals -1');
    expect(preSample).toContain('poker_memory_unattributed_non_heap_mb -1');

    const failed = renderHealthMetrics(null, false);
    expect(failed).toContain('poker_health_exporter_scrape_ok 0');
    expect(failed).toContain('poker_boot_dealer_ready_ms -1');
    expect(failed).toContain('poker_engine_uptime_seconds -1');
    expect(failed).toContain('poker_player_experience_ws_closed_samples 0');
    expect(failed).toContain('poker_player_experience_reconnect_samples 0');
  });

  it('safely falls back invalid ENGINE_HEALTH_TIMEOUT_MS values (NaN, -5, abc) to 5000ms without throwing', async () => {
    for (const bad of [NaN, -5, 0, 'abc', '', '   ', Infinity, -Infinity, 1e12, undefined, null]) {
      expect(normalizeTimeoutMs(bad as unknown as number), `input=${String(bad)}`).toBe(5000);
    }
    expect(normalizeTimeoutMs('2500')).toBe(2500);
    expect(normalizeTimeoutMs(1750.9)).toBe(1750);

    const fakeHealth = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          uptime: 95,
          playerExperience: {
            wsDisconnectRatePct: 22.2,
            samples: { wsClosed: 9, reconnects: 2 },
          },
        })
      );
    });
    fakeHealth.listen(0, '127.0.0.1');
    await once(fakeHealth, 'listening');
    serversToClose.push(fakeHealth);
    const healthPort = (fakeHealth.address() as { port: number }).port;
    const healthUrl = `http://127.0.0.1:${healthPort}/health`;

    for (const badTimeout of [NaN, -5, 'abc']) {
      const scraped = await scrapeEngineHealth(healthUrl, badTimeout as unknown as number);
      expect(scraped.ok, `scrapeEngineHealth(${String(badTimeout)})`).toBe(true);
    }

    const exporter = createHealthExporterServer({
      healthUrl,
      timeoutMs: NaN,
    });
    exporter.listen(0, '127.0.0.1');
    await once(exporter, 'listening');
    serversToClose.push(exporter);
    const expPort = (exporter.address() as { port: number }).port;

    const res = await fetchLoopbackText(`http://127.0.0.1:${expPort}/metrics`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('poker_health_exporter_scrape_ok 1');
    expect(res.text).toContain('poker_player_experience_ws_closed_samples 9');
    expect(res.text).toContain('poker_engine_uptime_seconds 95');
  });

  it('survives mid-body TCP reset and wall-clock slow-trickle timeout returning scrape_ok 0 without crashing', async () => {
    let mode: 'reset' | 'trickle' | 'ok' = 'reset';
    const timers: Array<ReturnType<typeof setInterval>> = [];

    const fakeHealth = createServer((_req, res) => {
      if (mode === 'reset') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"uptime": 12, "playerExperience": {"wsDisconn');
        setTimeout(() => {
          res.socket?.destroy();
        }, 15);
        return;
      }
      if (mode === 'trickle') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{');
        const iv = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(iv);
            return;
          }
          res.write(' ');
        }, 25);
        timers.push(iv);
        res.on('close', () => clearInterval(iv));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ uptime: 120 }));
    });
    fakeHealth.listen(0, '127.0.0.1');
    await once(fakeHealth, 'listening');
    serversToClose.push(fakeHealth);
    const healthPort = (fakeHealth.address() as { port: number }).port;

    const exporter = createHealthExporterServer({
      healthUrl: `http://127.0.0.1:${healthPort}/health`,
      timeoutMs: 120,
    });
    exporter.listen(0, '127.0.0.1');
    await once(exporter, 'listening');
    serversToClose.push(exporter);
    const expPort = (exporter.address() as { port: number }).port;

    try {
      // 1. Mid-body TCP reset must not crash exporter; must return scrape_ok 0.
      const resetRes = await fetchLoopbackText(`http://127.0.0.1:${expPort}/metrics`);
      expect(resetRes.status).toBe(200);
      expect(resetRes.text).toContain('poker_health_exporter_scrape_ok 0');
      expect(resetRes.text).toContain('poker_player_experience_ws_closed_samples 0');

      // 2. Slow-trickle response exceeding wall-clock deadline must abort & return scrape_ok 0.
      mode = 'trickle';
      const t0 = Date.now();
      const trickleRes = await fetchLoopbackText(`http://127.0.0.1:${expPort}/metrics`);
      const elapsedMs = Date.now() - t0;
      expect(trickleRes.status).toBe(200);
      expect(trickleRes.text).toContain('poker_health_exporter_scrape_ok 0');
      expect(elapsedMs).toBeLessThan(1500);

      // 3. Exporter remains healthy and serves live metrics on next scrape.
      mode = 'ok';
      const healthz = await fetchLoopbackText(`http://127.0.0.1:${expPort}/healthz`);
      expect(healthz.status).toBe(200);
      expect(healthz.text.trim()).toBe('ok');

      const okRes = await fetchLoopbackText(`http://127.0.0.1:${expPort}/metrics`);
      expect(okRes.status).toBe(200);
      expect(okRes.text).toContain('poker_health_exporter_scrape_ok 1');
      expect(okRes.text).toContain('poker_engine_uptime_seconds 120');
    } finally {
      for (const iv of timers) clearInterval(iv);
    }
  });

  it('serves live Prometheus exposition over loopback HTTP and degrades cleanly on upstream 503', async () => {
    let status = 200;
    let payload: unknown = {
      playerExperience: {
        reconnectP95Ms: 87,
        firstHandAfterThawMs: 1950,
        wsDisconnectRatePct: 0.4,
      },
      bootPhases: {
        dealerReadyMs: 22100,
      },
    };
    const fakeHealth = createServer((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
    fakeHealth.listen(0, '127.0.0.1');
    await once(fakeHealth, 'listening');
    serversToClose.push(fakeHealth);
    const healthPort = (fakeHealth.address() as { port: number }).port;

    const exporter = createHealthExporterServer({
      healthUrl: `http://127.0.0.1:${healthPort}/health`,
      timeoutMs: 2000,
    });
    exporter.listen(0, '127.0.0.1');
    await once(exporter, 'listening');
    serversToClose.push(exporter);
    const expPort = (exporter.address() as { port: number }).port;

    const okRes = await fetchLoopbackText(`http://127.0.0.1:${expPort}/metrics`);
    expect(okRes.status).toBe(200);
    const okText = okRes.text;
    expect(okText).toContain('poker_health_exporter_scrape_ok 1');
    expect(okText).toContain('poker_player_experience_reconnect_p95_ms 87');
    expect(okText).toContain('poker_player_experience_first_hand_after_thaw_ms 1950');
    expect(okText).toContain('poker_player_experience_ws_disconnect_rate_pct 0.4');
    expect(okText).toContain('poker_boot_dealer_ready_ms 22100');

    status = 503;
    payload = { error: 'unavailable' };
    const errRes = await fetchLoopbackText(`http://127.0.0.1:${expPort}/metrics`);
    expect(errRes.status).toBe(200);
    const errText = errRes.text;
    expect(errText).toContain('poker_health_exporter_scrape_ok 0');
    expect(errText).toContain('poker_player_experience_reconnect_p95_ms -1');
    expect(errText).toContain('poker_boot_dealer_ready_ms -1');
  });

  it('wires alert rules, sample/recency guards, exporter liveness, Grafana panels, compose parity, and deploy checks', () => {
    const alertRules = readFileSync(resolve(MON, 'alert-rules.yml'), 'utf8');
    for (const alertName of [
      'HostDiskNearlyFull',
      'ClusterHostDiskCritical',
      'ClusterHostInodeNearlyFull',
      'ClubArenaFleetReconnectP95High',
      'ClubArenaFleetWsDisconnectRateHigh',
      'EngineReleaseFirstHandAfterThawSlow',
      'EngineReleaseBootDealerReadySlow',
      'EngineHealthExporterMetricsBlind',
      'EngineHealthExporterMetricsStale',
    ]) {
      expect(alertRules, `missing alert ${alertName}`).toContain(`- alert: ${alertName}`);
    }
    expect(alertRules).toContain('node_filesystem_files_free');
    expect(alertRules).toContain('node_filesystem_files{');

    // Minimum-sample guards prevent low-volume false pages (e.g. wsClosed=9 -> 22.2%).
    const wsDisconnectRule = sliceBetween(
      alertRules,
      '- alert: ClubArenaFleetWsDisconnectRateHigh',
      '\n      - alert:'
    );
    expect(wsDisconnectRule).toContain('poker_player_experience_ws_closed_samples >= 20');

    const reconnectRule = sliceBetween(
      alertRules,
      '- alert: ClubArenaFleetReconnectP95High',
      '\n      - alert:'
    );
    expect(reconnectRule).toContain('poker_player_experience_reconnect_samples >= 5');

    // Recency/uptime gates prevent one-time slow boot or slow thaw from latching 24h+.
    const bootSlowRule = sliceBetween(
      alertRules,
      '- alert: EngineReleaseBootDealerReadySlow',
      '\n      - alert:'
    );
    expect(bootSlowRule).toContain('poker_engine_uptime_seconds >= 0');
    expect(bootSlowRule).toContain('poker_engine_uptime_seconds < 1800');

    const thawSlowRule = sliceBetween(
      alertRules,
      '- alert: EngineReleaseFirstHandAfterThawSlow',
      '\n      - alert:'
    );
    expect(thawSlowRule).toContain('max_over_time(poker_maintenance_break_active[30m]) == 1');
    expect(thawSlowRule).toContain('unless on() poker_maintenance_break_active == 1');

    // Exporter liveness alerts watch both target availability and scrape_ok.
    const exporterBlindRule = sliceBetween(
      alertRules,
      '- alert: EngineHealthExporterMetricsBlind',
      '\n      - alert:'
    );
    expect(exporterBlindRule).toContain('up{job="engine_health_exporter"} == 0');
    expect(exporterBlindRule).toContain('absent(up{job="engine_health_exporter"})');

    const exporterStaleRule = alertRules.slice(
      alertRules.indexOf('- alert: EngineHealthExporterMetricsStale')
    );
    expect(exporterStaleRule).toContain('poker_health_exporter_scrape_ok == 0');

    const dashboard = JSON.parse(
      readFileSync(resolve(MON, 'grafana-dashboards/poker-engine.json'), 'utf8')
    );
    expect(Array.isArray(dashboard.panels)).toBe(true);
    const ids = dashboard.panels.map((p: { id: number }) => p.id);
    expect(new Set(ids).size).toBe(ids.length);

    const allExprs = dashboard.panels
      .flatMap((p: { targets?: Array<{ expr?: string }> }) => p.targets ?? [])
      .map((t: { expr?: string }) => t.expr ?? '')
      .join('\n');
    for (const metric of [
      'poker_health_exporter_scrape_ok',
      'poker_player_experience_reconnect_p95_ms',
      'poker_player_experience_first_hand_after_thaw_ms',
      'poker_player_experience_ws_disconnect_rate_pct',
      'poker_player_experience_ws_closed_samples',
      'poker_player_experience_reconnect_samples',
      'poker_boot_dealer_ready_ms',
      'poker_engine_uptime_seconds',
      'poker_engine_action_processing_avg_ms',
      'poker_engine_broadcast_avg_ms',
      'poker_event_loop_recent_p99_ms',
      'poker_horse_authority_unexpected_refusals',
      'poker_memory_unattributed_non_heap_mb',
      'node_filesystem_avail_bytes',
      'node_filesystem_size_bytes',
      'node_filesystem_files_free',
      'node_filesystem_files',
    ]) {
      expect(allExprs, `missing Grafana panel metric ${metric}`).toContain(metric);
    }

    const promMain = readFileSync(resolve(MON, 'prometheus.yml'), 'utf8');
    const promEngine01 = readFileSync(resolve(MON, 'engine-01/prometheus.yml'), 'utf8');
    const composeMain = readFileSync(resolve(MON, 'docker-compose.yml'), 'utf8');
    const composeEngine01 = readFileSync(resolve(MON, 'engine-01/docker-compose.yml'), 'utf8');
    const deploy = readFileSync(resolve(MON, 'deploy.sh'), 'utf8');

    for (const cfg of [promMain, promEngine01]) {
      expect(cfg).toContain('- job_name: engine_health_exporter');
      expect(cfg).toContain('engine-health-exporter:9108');
    }

    for (const [label, cfg] of [
      ['docker-compose.yml', composeMain],
      ['engine-01/docker-compose.yml', composeEngine01],
    ] as const) {
      const serviceBlock = cfg.slice(cfg.indexOf('engine-health-exporter:'));
      expect(serviceBlock, `${label} missing engine-health-exporter service`).toContain(
        'engine-health-exporter:'
      );
      expect(serviceBlock, `${label} missing mem_limit`).toContain('mem_limit: 128m');
      expect(serviceBlock, `${label} missing NODE_OPTIONS`).toContain(
        'NODE_OPTIONS=--max-old-space-size=96'
      );
      expect(serviceBlock, `${label} missing exporter bind mount`).toContain(
        './engine-health-exporter.mjs:/app/engine-health-exporter.mjs:ro'
      );
      expect(serviceBlock, `${label} missing /healthz healthcheck`).toContain('healthcheck:');
      expect(serviceBlock, `${label} missing /healthz URL`).toContain(
        'http://127.0.0.1:9108/healthz'
      );
    }

    expect(deploy).toContain('engine-health-exporter.mjs');
    expect(deploy).toContain(
      'docker compose up -d --no-deps --force-recreate engine-health-exporter'
    );
    expect(deploy).toContain('http://127.0.0.1:9108/healthz');
    expect(deploy).toContain('poker_health_exporter_scrape_ok == 1');
    expect(existsSync(resolve(MON, 'engine-health-exporter.mjs'))).toBe(true);
  });

  it('deploy.sh passes bash syntax check and fails deploy when /healthz or fresh scrape_ok != 1', () => {
    const deployPath = resolve(MON, 'deploy.sh');
    const syntax = spawnSync('bash', ['-n', deployPath], { encoding: 'utf8' });
    expect(syntax.status, syntax.stderr).toBe(0);

    const deploy = readFileSync(deployPath, 'utf8');
    const start = deploy.indexOf(
      '# Probe /healthz inside the recreated engine-health-exporter container.'
    );
    const end = deploy.indexOf('\n# Targets up?', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = deploy.slice(start, end);

    const runBlock = (healthzRc: number, promResponse: string) => {
      const script = [
        'set -euo pipefail',
        'FAIL=0',
        'EXPORTER_RECREATED_AT=1700000000',
        `docker() { return ${healthzRc}; }`,
        `curl() { printf '%s' '${promResponse}'; }`,
        'sleep() { :; }',
        block,
        'echo "FINAL_FAIL=$FAIL"',
      ].join('\n');
      const res = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 10000 });
      expect(res.status, res.stderr).toBe(0);
      const match = /FINAL_FAIL=(\d+)/.exec(res.stdout);
      expect(match, res.stdout).not.toBeNull();
      return Number(match![1]);
    };

    // Healthy /healthz + fresh scrape_ok == 1 -> FAIL stays 0.
    expect(runBlock(0, '{"status":"success","data":{"result":[{"value":[1700000010,"1"]}]}}')).toBe(
      0
    );
    // Healthy /healthz + scrape_ok == 0 -> increments FAIL.
    expect(runBlock(0, '{"status":"success","data":{"result":[{"value":[1700000010,"0"]}]}}')).toBe(
      1
    );
    // Healthy /healthz + missing/stale result -> increments FAIL.
    expect(runBlock(0, '{"status":"success","data":{"result":[]}}')).toBe(1);
    // Failing /healthz + missing scrape -> increments FAIL twice.
    expect(runBlock(1, '{"status":"success","data":{"result":[]}}')).toBe(2);
  });

  it('passes check-monitoring-drift.mjs with zero broken mounts, missing producers, or dangling runbooks', () => {
    const out = execFileSync(
      process.execPath,
      [resolve(ROOT, 'scripts/ci/check-monitoring-drift.mjs')],
      {
        cwd: ROOT,
        encoding: 'utf8',
      }
    );
    expect(out).toContain('OK:');
  });
});
